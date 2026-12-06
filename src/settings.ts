import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// Providers the chat can run on. Provider ids match pi-ai's provider ids.
export const PROVIDER_IDS = ["anthropic", "openai", "meta"] as const;
export type ProviderId = (typeof PROVIDER_IDS)[number];
export function isProviderId(v: unknown): v is ProviderId {
	return typeof v === "string" && (PROVIDER_IDS as readonly string[]).includes(v);
}
// Absent provider means Anthropic, so settings saved before multi-provider support still load.
export function providerOf(s: { provider?: string }): ProviderId {
	return isProviderId(s.provider) ? s.provider : "anthropic";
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
};

export type ModelInfo = { id: string; name: string; contextWindow: number; provider?: string; thinkingLevels?: string[] };

export const MIN_CONTEXT_LIMIT = 20000;
// Room kept free for the answer: the limit can never reach the model's full window.
export const ANSWER_ROOM = 4096;
export const DEFAULT_RESERVE = 16384;
export const KEEP_RECENT_MAX = 20000;
export const DEFAULT_MAX_TURNS = 50;
// Default "Compact at" limit for a fresh install (the user chose 100,000 tokens with Haiku 5.5).
export const DEFAULT_CONTEXT_LIMIT = 100000;
export const MAX_TURNS_CAP = 500;

export function maxContextLimit(info: ModelInfo): number {
	return info.contextWindow - ANSWER_ROOM;
}

export function defaultSettings(info: ModelInfo, modelId: string): ChatSettings {
	return { provider: info.provider ?? "anthropic", modelId, thinkingLevel: DEFAULT_THINKING, contextLimit: Math.min(DEFAULT_CONTEXT_LIMIT, info.contextWindow - DEFAULT_RESERVE), maxTurns: DEFAULT_MAX_TURNS };
}

// Returns an error message, or undefined when the settings are usable with this model.
export function checkSettings(s: ChatSettings, info: ModelInfo): string | undefined {
	if (s.thinkingLevel !== undefined && !isThinkingLevel(s.thinkingLevel)) return `Thinking must be one of: ${THINKING_LEVELS.join(", ")}.`;
	if (!Number.isInteger(s.contextLimit)) return "Context limit must be a whole number of tokens.";
	if (s.contextLimit < MIN_CONTEXT_LIMIT) return `Context limit must be at least ${MIN_CONTEXT_LIMIT.toLocaleString("en-US")} tokens.`;
	if (!Number.isInteger(s.maxTurns) || s.maxTurns < 1 || s.maxTurns > MAX_TURNS_CAP) return `Max tool rounds must be a whole number from 1 to ${MAX_TURNS_CAP}.`;
	if (s.contextLimit > maxContextLimit(info)) return `Context limit must be at most ${maxContextLimit(info).toLocaleString("en-US")} tokens for ${info.name}.`;
	return undefined;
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
export function readSettingsFile(dataDir: string): Record<string, unknown> {
	try {
		const raw = JSON.parse(readFileSync(join(dataDir, "settings.json"), "utf8")) as unknown;
		return raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
	} catch {
		return {};
	}
}

export function writeSettingsFile(dataDir: string, data: Record<string, unknown>): void {
	mkdirSync(dataDir, { recursive: true });
	const path = join(dataDir, "settings.json");
	writeFileSync(`${path}.tmp`, JSON.stringify(data, null, 2));
	renameSync(`${path}.tmp`, path);
}

export function loadSettings(dataDir: string): ChatSettings | undefined {
	const raw = readSettingsFile(dataDir) as Partial<ChatSettings>;
	if (typeof raw.modelId === "string" && typeof raw.contextLimit === "number") {
		return { ...(isProviderId(raw.provider) ? { provider: raw.provider } : {}), ...(isThinkingLevel(raw.thinkingLevel) ? { thinkingLevel: raw.thinkingLevel } : {}), modelId: raw.modelId, contextLimit: raw.contextLimit, maxTurns: typeof raw.maxTurns === "number" ? raw.maxTurns : DEFAULT_MAX_TURNS };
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
