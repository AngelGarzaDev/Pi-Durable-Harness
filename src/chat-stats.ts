// Per-chat usage statistics for the footer readout (cost, token totals, cache hit rate, context fill),
// read from Pi Durable's "pi.usage" ledger document. The ledger already rides along in every conversation
// view the server sends to the browser; this module only reads it defensively (same pattern as
// src/working.ts) and estimates the current context size from the view window's model messages.
// The estimate anchors on the newest assistant usage (pi-ai's estimateContextTokens — the same estimator
// compaction uses), so it reflects folding/compaction; right after a compaction with no new response yet
// it can be briefly stale.
import { estimateContextTokens } from "@earendil-works/pi-ai/utils/estimate";
import type { Message } from "@earendil-works/pi-ai";
import { EMERGENCY_AT, GENTLE_AT } from "./billion-context/nudge.js";

export type UsageTotals = { input: number; output: number; cacheRead: number; cacheWrite: number; costUsd: number };
// nudgeGentle/nudgeEmergency are the billion-context nudge thresholds (fractions of contextLimit), sent so the
// browser footer colours the context % at exactly the levels that trigger a nudge — one source of truth in
// nudge.ts; retuning GENTLE_AT/EMERGENCY_AT there moves the footer colours with them.
export type ChatStats = UsageTotals & { contextTokens: number | null; contextLimit: number; contextWindow: number; nudgeGentle: number; nudgeEmergency: number };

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

/**
 * Estimated tokens in the active context, from the view window's model messages; null when the window
 * holds no messages yet. The window is the newest entries, and the estimate anchors on the newest
 * assistant usage inside it, so older history outside the window is still accounted for.
 */
export function contextTokens(entries: readonly StatsEntry[] | undefined): number | null {
	const messages: Message[] = [];
	if (Array.isArray(entries)) {
		for (const entry of entries) {
			if (Array.isArray(entry?.model)) messages.push(...(entry.model as Message[]));
		}
	}
	if (!messages.length) return null;
	try {
		return estimateContextTokens(messages).tokens;
	} catch {
		return null;
	}
}

/** Everything the browser footer needs for one chat, from its current view. */
export function chatStats(
	docs: Record<string, unknown> | undefined,
	entries: readonly StatsEntry[] | undefined,
	contextLimit: number,
	contextWindow: number,
): ChatStats {
	return {
		...usageTotals(docs),
		contextTokens: contextTokens(entries),
		contextLimit: num(contextLimit),
		contextWindow: num(contextWindow),
		nudgeGentle: GENTLE_AT,
		nudgeEmergency: EMERGENCY_AT,
	};
}
