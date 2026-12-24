import { join } from "node:path";
import { readJsonObjectFile, writeJsonAtomic } from "../lib/json-file.js";
import { parseAllowCidrs } from "../../shared/egress-allow.js";

// Providers the chat can run on. Provider ids match pi-ai's provider ids.
export const PROVIDER_IDS = ["anthropic", "openai", "meta"] as const;
export type ProviderId = (typeof PROVIDER_IDS)[number];
export function isProviderId(v: unknown): v is ProviderId {
	return typeof v === "string" && (PROVIDER_IDS as readonly string[]).includes(v);
}
// Absent provider means Anthropic, so settings saved before multi-provider support still load.
export const CUSTOM_PROVIDER_ID_RE = /^[a-z][a-z0-9_]{1,31}$/;
const registeredCustomProviderIds = new Set<string>();
export function isCustomProviderIdShape(v: unknown): v is string {
	return typeof v === "string" && CUSTOM_PROVIDER_ID_RE.test(v) && !isProviderId(v);
}
export function registerCustomProviderId(id: string): void {
	if (isCustomProviderIdShape(id)) registeredCustomProviderIds.add(id);
}
export function unregisterCustomProviderId(id: string): void {
	registeredCustomProviderIds.delete(id);
}
export function isRegisteredCustomProviderId(v: unknown): boolean {
	return typeof v === "string" && registeredCustomProviderIds.has(v);
}
export function registeredCustomProviderIdsList(): string[] {
	return [...registeredCustomProviderIds];
}
export function customProviderSecretName(id: string): string {
	return `${id}_api_key`;
}
export function isCustomProviderSecretName(v: unknown): boolean {
	return typeof v === "string" && v.endsWith("_api_key") && isCustomProviderIdShape(v.slice(0, -8));
}
// Absent provider means Anthropic, so settings saved before multi-provider support still load.
// A registered custom provider (PLAN PROV1) is kept; anything else falls back to Anthropic.
export function providerOf(s: { provider?: string }): string {
	return isProviderId(s.provider) || isRegisteredCustomProviderId(s.provider) ? s.provider! : "anthropic";
}

// Thinking levels, in pi-ai order. "off" is the default (and the only level non-reasoning models support).
export const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type ThinkingLevel = (typeof THINKING_LEVELS)[number];
export function isThinkingLevel(v: unknown): v is ThinkingLevel {
	return typeof v === "string" && (THINKING_LEVELS as readonly string[]).includes(v);
}
export const DEFAULT_THINKING: ThinkingLevel = "off";

// Chat settings the user picks in the browser. Saved as JSON in the data volume so they survive restarts.
export type ChatSettings = {
	provider?: string;
	modelId: string;
	// How hard the model thinks before answering. Optional so settings saved before this field still load (then "off").
	thinkingLevel?: string;
	// Compact when the chat reaches this many tokens. Must leave room for the answer (see MIN/max below).
	contextLimit: number;
	// Most tool rounds one answer may take before it stops. Guards against runaway loops.
	maxTurns: number;
	// Most subagents (delegate children) running at once across all chats. Optional so settings saved
	// before the cap existed still load (then DEFAULT_MAX_SUBAGENTS applies — see maxSubagentsOf).
	maxSubagents?: number;
	// LAN CIDR ranges (comma-separated ip/prefix) the egress filter allows beside public addresses,
	// saved from the General settings GUI field. Optional: absent = never saved (the egress env
	// default applies); "" = saved empty (public only). See shared/egress-allow.ts.
	lanAllowCidrs?: string;
};

export type ModelInfo = { id: string; name: string; contextWindow: number; provider?: string; thinkingLevels?: string[] };

export const MIN_CONTEXT_LIMIT = 20000;
// Room kept free for the answer: the limit can never reach the model's full window.
export const ANSWER_ROOM = 4096;
export const KEEP_RECENT_MAX = 20000;
export const DEFAULT_MAX_TURNS = 50;
// The former fixed default "Compact at" limit for a fresh install. Kept only so a saved
// settings.json limit of exactly this value can be recognised as the old default (not a
// deliberate choice) and migrated to the model's max — see migrateLegacyDefaultContextLimit.
export const LEGACY_DEFAULT_CONTEXT_LIMIT = 100000;
export const MAX_TURNS_CAP = 500;
// Global cap on simultaneously running subagents (delegate children, foreground and background, all
// chats combined). The General settings form edits it; the delegate tool enforces it at spawn.
export const DEFAULT_MAX_SUBAGENTS = 4;
export const MAX_SUBAGENTS_CAP = 32;

/** The effective subagent cap for a settings object: the saved value when usable, else the default. */
export function maxSubagentsOf(s: { maxSubagents?: unknown }): number {
	return typeof s.maxSubagents === "number" && Number.isInteger(s.maxSubagents) && s.maxSubagents >= 1 && s.maxSubagents <= MAX_SUBAGENTS_CAP
		? s.maxSubagents
		: DEFAULT_MAX_SUBAGENTS;
}

export function maxContextLimit(info: ModelInfo): number {
	return info.contextWindow - ANSWER_ROOM;
}

export function defaultSettings(info: ModelInfo, modelId: string): ChatSettings {
	// "Compact at" defaults to the model's max context size (window minus ANSWER_ROOM, the largest
	// value checkSettings accepts) — user decision 2026-12-11, replacing the fixed 100,000 default.
	return { provider: info.provider ?? "anthropic", modelId, thinkingLevel: DEFAULT_THINKING, contextLimit: maxContextLimit(info), maxTurns: DEFAULT_MAX_TURNS, maxSubagents: DEFAULT_MAX_SUBAGENTS };
}

/**
 * One-time migration for installs saved under the old fixed default: a saved limit of exactly
 * LEGACY_DEFAULT_CONTEXT_LIMIT becomes the saved model's max. Any other saved value is a
 * deliberate choice and is returned unchanged. A model whose max is below MIN_CONTEXT_LIMIT
 * keeps its saved value (the migrated value would be rejected by checkSettings).
 */
export function migrateLegacyDefaultContextLimit(s: ChatSettings, info: ModelInfo): ChatSettings {
	if (s.contextLimit !== LEGACY_DEFAULT_CONTEXT_LIMIT) return s;
	const max = maxContextLimit(info);
	if (max < MIN_CONTEXT_LIMIT) return s;
	return { ...s, contextLimit: max };
}

// Returns an error message, or undefined when the settings are usable with this model.
export function checkSettings(s: ChatSettings, info: ModelInfo): string | undefined {
	if (s.thinkingLevel !== undefined && !isThinkingLevel(s.thinkingLevel)) return `Thinking must be one of: ${THINKING_LEVELS.join(", ")}.`;
	if (!Number.isInteger(s.contextLimit)) return "Context limit must be a whole number of tokens.";
	if (s.contextLimit < MIN_CONTEXT_LIMIT) return `Context limit must be at least ${MIN_CONTEXT_LIMIT.toLocaleString("en-US")} tokens.`;
	if (!Number.isInteger(s.maxTurns) || s.maxTurns < 1 || s.maxTurns > MAX_TURNS_CAP) return `Max tool rounds must be a whole number from 1 to ${MAX_TURNS_CAP}.`;
	if (s.contextLimit > maxContextLimit(info)) return `Context limit must be at most ${maxContextLimit(info).toLocaleString("en-US")} tokens for ${info.name}.`;
	if (s.maxSubagents !== undefined && (!Number.isInteger(s.maxSubagents) || s.maxSubagents < 1 || s.maxSubagents > MAX_SUBAGENTS_CAP)) return `Max subagents must be a whole number from 1 to ${MAX_SUBAGENTS_CAP}.`;
	if (s.lanAllowCidrs !== undefined) {
		try {
			parseAllowCidrs(s.lanAllowCidrs);
		} catch (error) {
			return "LAN ranges: " + (error instanceof Error ? error.message : String(error));
		}
	}
	return undefined;
}

/** The lanAllowCidrs a settings.set save should store: the trimmed GUI string, or the current
 * value when the frame carries none. A never-saved setting (undefined) stays undefined while the
 * GUI field is blank, so an unrelated Apply cannot silently replace the EGRESS_ALLOW_CIDRS env
 * default with saved-empty; clearing takes effect once ranges were saved before. */
export function resolveLanAllowSave(incoming: unknown, current: string | undefined): string | undefined {
	const value = typeof incoming === "string" ? incoming.trim() : current;
	return current === undefined && value === "" ? undefined : value;
}

// Pi Durable compaction policy for these settings. reserveTokens is what it reads as "room kept free".
export function compactionFor(s: ChatSettings, info: ModelInfo) {
	return {
		enabled: true,
		reserveTokens: info.contextWindow - s.contextLimit,
		keepRecentTokens: Math.min(KEEP_RECENT_MAX, Math.floor(s.contextLimit / 2)),
	};
}

// settings.json holds the global chat settings and, under "reviews", per-chat answer review settings (review.ts).
// Corrupt or non-object file: readJsonObjectFile logs once, keeps a .bak-corrupt copy and returns {},
// so saveSettings/saveGitRemote spreading this result cannot silently discard the other keys.
export function readSettingsFile(dataDir: string): Record<string, unknown> {
	return readJsonObjectFile(join(dataDir, "settings.json"), "settings.json");
}

export function writeSettingsFile(dataDir: string, data: Record<string, unknown>): void {
	const path = join(dataDir, "settings.json");
	writeJsonAtomic(path, data, { mkdir: true });
}

export function loadSettings(dataDir: string): ChatSettings | undefined {
	const raw = readSettingsFile(dataDir) as Partial<ChatSettings>;
	if (typeof raw.modelId === "string" && typeof raw.contextLimit === "number") {
		return { ...((isProviderId(raw.provider) || isRegisteredCustomProviderId(raw.provider)) ? { provider: raw.provider } : {}), ...(isThinkingLevel(raw.thinkingLevel) ? { thinkingLevel: raw.thinkingLevel } : {}), modelId: raw.modelId, contextLimit: raw.contextLimit, maxTurns: typeof raw.maxTurns === "number" ? raw.maxTurns : DEFAULT_MAX_TURNS, ...(typeof raw.maxSubagents === "number" && Number.isInteger(raw.maxSubagents) && raw.maxSubagents >= 1 && raw.maxSubagents <= MAX_SUBAGENTS_CAP ? { maxSubagents: raw.maxSubagents } : {}), ...(typeof raw.lanAllowCidrs === "string" ? { lanAllowCidrs: raw.lanAllowCidrs } : {}) };
	}
	return undefined;
}

// Keeps the other keys of settings.json (the per-chat review settings) when the chat settings change.
export function saveSettings(dataDir: string, s: ChatSettings): void {
	writeSettingsFile(dataDir, { ...readSettingsFile(dataDir), ...s });
}

// The git remote typed in the browser (settings.json, key gitRemoteUrl). Not a secret: it is a plain address.
export function loadGitRemote(dataDir: string): string {
	const v = readSettingsFile(dataDir).gitRemoteUrl;
	return typeof v === "string" ? v : "";
}

export function saveGitRemote(dataDir: string, url: string): void {
	writeSettingsFile(dataDir, { ...readSettingsFile(dataDir), gitRemoteUrl: url });
}
