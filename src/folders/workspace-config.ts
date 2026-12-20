import { join } from "node:path";
import { readJsonFile, readJsonObjectFile, writeJsonAtomic } from "../lib/json-file.js";
import { checkSettings, providerOf, type ChatSettings, type ModelInfo } from "../chats/settings.js";

// Defaults one workspace folder (/workspace/<name>) sets for the chats in it. A missing field inherits the global value.
// Instructions and AGENTS.md live elsewhere (workspace-instructions.json, and the file in the folder).
export type WorkspaceConfig = {
	provider?: string;
	modelId?: string;
	thinkingLevel?: string;
	contextLimit?: number;
	maxTurns?: number;
	// MCP server names that are ON for chats in this folder (an allowlist). A folder with this field gets only these servers.
	// New folders start with [] (none on). Folders created before this field keep using disabledMcp.
	enabledMcp?: string[];
	// Legacy switch-off list, used only when enabledMcp is not set. MCP server names that are switched off for chats in this folder.
	disabledMcp?: string[];
	// Lets the voice chat of this folder (Home Assistant) use the folder's tools. Off by default: voice chats get no tools.
	voiceTools?: boolean;
	// Codemode: chats in this folder offer only the codemode funnel (codemode + parked tools) instead of
	// every tool directly. On by default: absent means on; only an explicit false opts the folder out.
	codemode?: boolean;
	// "Scope": "folder" (the default when absent) confines chats to /workspace/<folder>; "workspace" lets chats
	// use the whole workspace (the parent and its subdirectories). Enforced by the runner (runner/confine.ts).
	// This replaces the legacy "orchestrator" switch: orchestrator:true migrates to scope:"workspace" (cleanConfig).
	scope?: "folder" | "workspace";
	// "Internet": a sandboxed (folder-scope) chat in this folder may reach the internet through the runner's filtered
	// proxy (runner/egress.ts). Off by default: a sandboxed command has no network at all. The legacy "browser"
	// switch folds into this: browser:true migrates to internet:true (cleanConfig).
	internet?: boolean;
	// "Pushes without asking" ("Allow always"): chats in this folder push non-main branches without an approval
	// card (main always asks). Off by default. Every chat in the folder inherits it; the app-token reauth
	// window is needed to change it. Migrated at startup from the legacy per-chat push-allow.json (server.ts).
	pushWithoutAsking?: boolean;
};

export type WorkspaceConfigs = Record<string, WorkspaceConfig>;

const FIELDS = ["provider", "modelId", "thinkingLevel", "contextLimit", "maxTurns", "enabledMcp", "disabledMcp", "voiceTools", "codemode", "scope", "internet", "pushWithoutAsking"] as const;

// The names of MCP servers that are switched off for a chat in a folder with this config (`names` = every server name).
// enabledMcp, when present, wins: every server not in it is off. Otherwise the legacy disabledMcp list applies.
export function mcpDisabledFor(cfg: WorkspaceConfig | undefined, names: string[]): string[] {
	if (cfg?.enabledMcp) return names.filter((n) => !cfg.enabledMcp!.includes(n));
	return cfg?.disabledMcp ?? [];
}

// Codemode is on by default in every folder (owner 2026-12-19): only an explicit `codemode: false`
// opts a folder out. The stored config stays absent for default folders; the effective value is
// computed here for both the workspace settings payload and chat apply.
export function codemodeOnFor(cfg: WorkspaceConfig | undefined): boolean {
	return cfg?.codemode !== false;
}

function uniqueNames(list: unknown[]): string[] {
	return [...new Set(list.filter((n): n is string => typeof n === "string" && n !== ""))];
}

// Keeps only known fields with the right types. A bad entry is dropped, not repaired.
// Legacy migration: a valid incoming scope wins, else legacy orchestrator:true becomes scope:"workspace"
// (orchestrator:false becomes scope:"folder"). Internet is on when either the incoming internet switch or
// the legacy browser switch was on. Legacy keys never appear in the output. Scope/internet are only
// materialised when scope, internet or a legacy switch was present, so an empty or unrelated config
// stays empty (absent scope/internet keep their folder/off defaults) exactly as before.
export function cleanConfig(raw: unknown): WorkspaceConfig | undefined {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
	const r = raw as Record<string, unknown>;
	const out: WorkspaceConfig = {};
	if (typeof r.provider === "string" && r.provider !== "") out.provider = r.provider;
	if (typeof r.modelId === "string" && r.modelId !== "") out.modelId = r.modelId;
	if (typeof r.thinkingLevel === "string" && r.thinkingLevel !== "") out.thinkingLevel = r.thinkingLevel;
	if (Number.isInteger(r.contextLimit)) out.contextLimit = r.contextLimit as number;
	if (Number.isInteger(r.maxTurns)) out.maxTurns = r.maxTurns as number;
	if (typeof r.voiceTools === "boolean") out.voiceTools = r.voiceTools;
	if (typeof r.codemode === "boolean") out.codemode = r.codemode;
	if (r.scope === "folder" || r.scope === "workspace") out.scope = r.scope;
	else if (typeof r.orchestrator === "boolean") out.scope = r.orchestrator ? "workspace" : "folder";
	if (typeof r.internet === "boolean" || typeof r.browser === "boolean") out.internet = r.internet === true || r.browser === true;
	if (typeof r.pushWithoutAsking === "boolean") out.pushWithoutAsking = r.pushWithoutAsking;
	if (Array.isArray(r.enabledMcp)) out.enabledMcp = uniqueNames(r.enabledMcp);
	if (Array.isArray(r.disabledMcp)) {
		const names = uniqueNames(r.disabledMcp);
		if (names.length > 0) out.disabledMcp = names;
	}
	return Object.keys(out).length > 0 ? out : undefined;
}

function workspaceConfigPath(dataDir: string): string {
	return join(dataDir, "workspace-config.json");
}

// True when the file exists but cannot be used: unparsable, or a valid JSON non-object at the top
// level. Mirrors the classification readJsonObjectFile uses for its {} fallback.
function workspaceConfigFileCorrupt(path: string): boolean {
	const probe = readJsonFile(path);
	return (
		probe.status === "corrupt" ||
		(probe.status === "ok" && (typeof probe.value !== "object" || probe.value === null || Array.isArray(probe.value)))
	);
}

export function loadWorkspaceConfigs(dataDir: string): WorkspaceConfigs {
	const path = workspaceConfigPath(dataDir);
	if (workspaceConfigFileCorrupt(path)) {
		// Fail CLOSED: readJsonObjectFile logs once and keeps a .bak-corrupt copy, then every
		// folder resolves to { enabledMcp: [] } — so mcpDisabledFor disables EVERY MCP server
		// (including ssh-<host>) instead of the {} -> undefined path re-enabling them all.
		// Saves refuse to overwrite the corrupt file (see saveWorkspaceConfigs) until it is
		// repaired by hand; the corrupt original and its backup are left untouched.
		readJsonObjectFile(path, "workspace-config.json");
		return new Proxy({}, {
			get: (_target, key) => (typeof key === "string" && key !== "then" ? { enabledMcp: [] } : undefined),
		}) as WorkspaceConfigs;
	}
	const raw = readJsonObjectFile(path, "workspace-config.json");
	const out: WorkspaceConfigs = {};
	for (const [folder, value] of Object.entries(raw)) {
		const c = cleanConfig(value);
		if (c) out[folder] = c;
	}
	return out;
}

export function saveWorkspaceConfigs(dataDir: string, map: WorkspaceConfigs): void {
	const path = workspaceConfigPath(dataDir);
	if (workspaceConfigFileCorrupt(path)) {
		throw new Error(
			"workspace-config.json is corrupt; repair it before saving folder settings (a copy of the corrupt file is kept at workspace-config.json.bak-corrupt).",
		);
	}
	writeJsonAtomic(path, map, { mkdir: true });
}

// Checks a config as sent by the browser. Returns the cleaned config, or an error message.
// `null` on a field means "inherit the global value" and is dropped. The model must exist; the limits are checked
// against the model the folder would really use (its own, or the global one).
export function checkWorkspaceConfig(
	raw: unknown,
	global: ChatSettings,
	lookup: (modelId: string, provider?: string) => ModelInfo | undefined,
): { config: WorkspaceConfig } | { error: string } {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { error: "Workspace settings must be an object." };
	const r = raw as Record<string, unknown>;
	const out: WorkspaceConfig = {};
	for (const key of FIELDS) if (r[key] !== undefined && r[key] !== null) (out as Record<string, unknown>)[key] = r[key];
	if (out.provider !== undefined && typeof out.provider !== "string") return { error: "Provider must be a name." };
	if (out.modelId !== undefined && (typeof out.modelId !== "string" || !lookup(out.modelId, typeof out.provider === "string" ? out.provider : providerOf(global)))) return { error: "Unknown model." };
	if (out.contextLimit !== undefined && typeof out.contextLimit !== "number") return { error: "Context limit must be a number." };
	if (out.maxTurns !== undefined && typeof out.maxTurns !== "number") return { error: "Max tool rounds must be a number." };
	if (out.thinkingLevel !== undefined && typeof out.thinkingLevel !== "string") return { error: "Thinking must be a level name." };
	if (out.voiceTools !== undefined && typeof out.voiceTools !== "boolean") return { error: "Voice tools must be on or off." };
	if (out.codemode !== undefined && typeof out.codemode !== "boolean") return { error: "Codemode must be on or off." };
	if (out.scope !== undefined && out.scope !== "folder" && out.scope !== "workspace") return { error: 'Scope must be "folder" or "workspace".' };
	if (out.internet !== undefined && typeof out.internet !== "boolean") return { error: "Internet access must be on or off." };
	if (out.pushWithoutAsking !== undefined && typeof out.pushWithoutAsking !== "boolean") return { error: "Pushes without asking must be on or off." };
	if (out.disabledMcp !== undefined && (!Array.isArray(out.disabledMcp) || out.disabledMcp.some((n) => typeof n !== "string"))) {
		return { error: "Disabled MCP servers must be a list of names." };
	}
	if (out.enabledMcp !== undefined && (!Array.isArray(out.enabledMcp) || out.enabledMcp.some((n) => typeof n !== "string"))) {
		return { error: "Enabled MCP servers must be a list of names." };
	}
	// Legacy orchestrator/browser keys (an old client, or a caller passing a saved config) are not validated
	// any more and are not in FIELDS; boolean ones are handed to cleanConfig so they still fold into
	// scope/internet, and non-boolean ones are ignored.
	const legacy: Record<string, unknown> = {};
	if (typeof r.orchestrator === "boolean") legacy.orchestrator = r.orchestrator;
	if (typeof r.browser === "boolean") legacy.browser = r.browser;
	const cleaned = cleanConfig({ ...out, ...legacy }) ?? {};
	// Check the combination the folder would really run with, not each field alone.
	const merged: ChatSettings = {
		provider: cleaned.provider ?? providerOf(global),
		modelId: cleaned.modelId ?? global.modelId,
		...(cleaned.thinkingLevel ?? global.thinkingLevel ? { thinkingLevel: cleaned.thinkingLevel ?? global.thinkingLevel } : {}),
		contextLimit: cleaned.contextLimit ?? global.contextLimit,
		maxTurns: cleaned.maxTurns ?? global.maxTurns,
	};
	const info = lookup(merged.modelId, merged.provider);
	if (!info) return { error: "Unknown model." };
	const problem = checkSettings(merged, info);
	if (problem) return { error: problem };
	return { config: cleaned };
}

// The settings a chat in this folder really runs with: the folder's fields over the global ones. If the combination
// is not valid (for example the global model changed to a smaller window), the global settings apply and `warning`
// says so.
export function resolveSettings(
	global: ChatSettings,
	cfg: WorkspaceConfig | undefined,
	lookup: (modelId: string, provider?: string) => ModelInfo | undefined,
): ChatSettings & { warning?: string } {
	if (!cfg) return global;
	const merged: ChatSettings = {
		...((cfg.provider ?? global.provider) ? { provider: cfg.provider ?? providerOf(global) } : {}),
		modelId: cfg.modelId ?? global.modelId,
		...((cfg.thinkingLevel ?? global.thinkingLevel) ? { thinkingLevel: cfg.thinkingLevel ?? global.thinkingLevel } : {}),
		contextLimit: cfg.contextLimit ?? global.contextLimit,
		maxTurns: cfg.maxTurns ?? global.maxTurns,
		// The subagent cap is global only (no per-folder override): pass the global value through.
		...(global.maxSubagents !== undefined ? { maxSubagents: global.maxSubagents } : {}),
	};
	const info = lookup(merged.modelId, merged.provider ?? providerOf(global));
	const problem = info ? checkSettings(merged, info) : `Unknown model ${merged.modelId}.`;
	if (problem) return { ...global, warning: `Workspace settings are not valid and are not used: ${problem}` };
	return merged;
}
