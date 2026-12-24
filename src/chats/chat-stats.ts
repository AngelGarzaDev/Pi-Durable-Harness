// Per-chat usage statistics for the footer readout (cost, token totals, cache hit rate, context fill,
// last-response tok/s), read from Pi Durable's "pi.usage" ledger document. The ledger already rides along in every
// conversation view the server sends to the browser; this module only reads it defensively (same pattern as
// src/agent/working.ts) and estimates the current context size from the view window's model messages.
// The estimate anchors on the newest assistant usage (estimateTokens from billion-context/nudge.ts, which wraps
// pi-ai's estimateContextTokens — the same estimator compaction uses, and the same one the 80%/90% nudge trigger
// uses, so the footer % and the nudge levels measure the same thing), so it reflects folding/compaction; right
// after a compaction with no new response yet it can be briefly stale. The tok/s rate is that newest completed response's output tokens over pi-ai's
// per-message `durationMs` (request start to response end, set by AssistantMessageEventStream on streamed
// responses and persisted on the message; absent on legacy/deferred messages, where the rate is null and
// the footer simply omits it). It is display-only: derived per view, never persisted, never model context.
import type { Message } from "@earendil-works/pi-ai";
import { EMERGENCY_AT, GENTLE_AT, estimateTokens } from "../extensions/billion-context/nudge.js";

export type UsageTotals = { input: number; output: number; cacheRead: number; cacheWrite: number; costUsd: number };
// nudgeGentle/nudgeEmergency are the billion-context nudge thresholds (fractions of contextLimit), sent so the
// browser footer colours the context % at exactly the levels that trigger a nudge — one source of truth in
// nudge.ts; retuning GENTLE_AT/EMERGENCY_AT there moves the footer colours with them.
export type ChatStats = UsageTotals & { contextTokens: number | null; contextLimit: number; contextWindow: number; nudgeGentle: number; nudgeEmergency: number; outputTps: number | null; lastOutputTokens: number; lastDurationMs: number; enforcement: { locked: boolean; stopped: boolean; fallbackRequested: boolean; restrictedRequests: number } | null };

type UsageDoc = { models?: unknown; tools?: unknown };

function num(value: unknown): number {
	const n = typeof value === "number" ? value : NaN;
	return Number.isFinite(n) && n > 0 ? n : 0;
}

function addBucket(totals: UsageTotals, bucket: unknown): void {
	if (!bucket || typeof bucket !== "object") return;
	for (const entry of Object.values(bucket as Record<string, unknown>)) {
		if (!entry || typeof entry !== "object") continue;
		const u = entry as { input?: unknown; output?: unknown; cacheRead?: unknown; cacheWrite?: unknown; cost?: { total?: unknown } };
		totals.input += num(u.input);
		totals.output += num(u.output);
		totals.cacheRead += num(u.cacheRead);
		totals.cacheWrite += num(u.cacheWrite);
		totals.costUsd += num(u.cost?.total);
	}
}

/** Cumulative billed totals from the pi.usage document (models + tools buckets); zeros when it is absent. */
export function usageTotals(docs: Record<string, unknown> | undefined): UsageTotals {
	const totals: UsageTotals = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0 };
	const doc = docs?.["pi.usage"] as UsageDoc | undefined;
	if (!doc || typeof doc !== "object") return totals;
	addBucket(totals, doc.models);
	addBucket(totals, doc.tools);
	return totals;
}

export type StatsEntry = { model?: readonly unknown[] };

/** The view window's flattened model messages, in order (shared by the context estimate and the tok/s scan). */
function flattenMessages(entries: readonly StatsEntry[] | undefined): Message[] {
	const messages: Message[] = [];
	if (Array.isArray(entries)) {
		for (const entry of entries) {
			if (Array.isArray(entry?.model)) messages.push(...(entry.model as Message[]));
		}
	}
	return messages;
}

function estimateFromMessages(messages: readonly Message[]): number | null {
	if (!messages.length) return null;
	try {
		return estimateTokens(messages);
	} catch {
		return null;
	}
}

/**
 * Estimated tokens in the active context, from the view window's model messages; null when the window
 * holds no messages yet. The window is the newest entries, and the estimate anchors on the newest
 * assistant usage inside it, so older history outside the window is still accounted for.
 */
export function contextTokens(entries: readonly StatsEntry[] | undefined): number | null {
	return estimateFromMessages(flattenMessages(entries));
}

/** Output rate of the newest completed assistant response: output tokens per second of generation. */
export type LastResponseRate = { outputTps: number; outputTokens: number; durationMs: number };

/**
 * Newest-first scan for the first assistant message with a usable output count and a positive
 * `durationMs` (pending partials, zero-output calls, legacy messages and deferred results are skipped,
 * so during streaming the footer keeps showing the last completed response's rate). Null when none qualify.
 */
function lastResponseRateFrom(messages: readonly Message[]): LastResponseRate | null {
	for (let i = messages.length - 1; i >= 0; i--) {
		const m = messages[i];
		if (m.role !== "assistant") continue;
		const output = num(m.usage?.output);
		const durationMs = m.durationMs;
		if (output > 0 && typeof durationMs === "number" && Number.isFinite(durationMs) && durationMs > 0) {
			return { outputTps: output / (durationMs / 1000), outputTokens: output, durationMs };
		}
	}
	return null;
}

/** Last completed response's output tok/s (plus the output/duration behind it) from a view window, or null. */
export function lastOutputTps(entries: readonly StatsEntry[] | undefined): LastResponseRate | null {
	return lastResponseRateFrom(flattenMessages(entries));
}

/** Everything the browser footer needs for one chat, from its current view. */
export function chatStats(
	docs: Record<string, unknown> | undefined,
	entries: readonly StatsEntry[] | undefined,
	contextLimit: number,
	contextWindow: number,
	enforcementState?: { stopped?: boolean; fallbackRequested?: boolean; restrictedRequests?: number },
): ChatStats {
	const messages = flattenMessages(entries);
	const rate = lastResponseRateFrom(messages);
	return {
		...usageTotals(docs),
		contextTokens: estimateFromMessages(messages),
		contextLimit: num(contextLimit),
		contextWindow: num(contextWindow),
		nudgeGentle: GENTLE_AT,
		nudgeEmergency: EMERGENCY_AT,
		outputTps: rate?.outputTps ?? null,
		lastOutputTokens: rate?.outputTokens ?? 0,
		lastDurationMs: rate?.durationMs ?? 0,
		enforcement: enforcementState ? { locked: true, stopped: enforcementState.stopped ?? false, fallbackRequested: enforcementState.fallbackRequested ?? false, restrictedRequests: enforcementState.restrictedRequests ?? 0 } : null,
	};
}
