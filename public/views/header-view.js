// Chat header + panel helpers (Phase 4). Pure helpers, so tests can load this file without a browser:
// the context ring, the model chip, the elapsed-working text, the folder label and the Usage-tab rows.
// Token and rate formatting is reused from chat-stats-view.js, never duplicated here.

import { cacheHitRate, formatTokens, formatTps } from "./chat-stats-view.js";

/** Chat-panel tabs in display order. Options is the default on every open; the caller owns the tab state. */
export const CHAT_TABS = ["options", "instructions", "schedules", "usage"];

/**
 * Context fill for the header ring: { fraction, pctText, level }, or the same shape all null when the
 * fill cannot be computed. Fraction is contextTokens/contextLimit clamped to 0..1 (an over-limit chat
 * still rings full). Level is the header's own classification ("attn" at >=60%, "err" at >=90%) — the
 * footer keeps colouring by the server nudge thresholds in chat-stats-view.js; that divergence is
 * deliberate (Phase 4 D6). Unusable stats never throw and never guess: stats must be an object,
 * contextLimit a positive finite number and contextTokens a finite number >= 0.
 */
export function contextRing(stats) {
	const none = { fraction: null, pctText: null, level: null };
	if (!stats || typeof stats !== "object") return none;
	const tokens = stats.contextTokens;
	const limit = stats.contextLimit;
	if (typeof tokens !== "number" || !Number.isFinite(tokens) || tokens < 0) return none;
	if (typeof limit !== "number" || !Number.isFinite(limit) || limit <= 0) return none;
	const fraction = Math.min(1, Math.max(0, tokens / limit));
	return {
		fraction,
		pctText: `${(fraction * 100).toFixed(1)}%`,
		level: fraction >= 0.9 ? "err" : fraction >= 0.6 ? "attn" : "ok",
	};
}

/**
 * Model chip text ("claude-x · high"), or null when no usable modelId is known (the caller then
 * hides the chip). A per-chat thinking level wins; otherwise the chip names the inherited default
 * level, falling back to "off" when thinking or its global is missing — mirroring app.js's
 * "Thinking follows the default (off…)" wording. The provider is not shown: the chip shows the
 * model name only.
 */
export function modelChipText(model, thinking) {
	const modelId = model && typeof model === "object" ? model.modelId : null;
	if (typeof modelId !== "string" || !modelId) return null;
	const level = thinking && typeof thinking === "object" ? thinking.level : null;
	if (typeof level === "string" && level) return `${modelId} · ${level}`;
	const globalLevel = thinking && typeof thinking === "object" ? thinking.global : null;
	return `${modelId} · Use default (${globalLevel ?? "off"})`;
}

/** Elapsed working time: "m:ss" under an hour, "h:mm:ss" at or over it, floored to whole seconds. Anything unusable is "0:00". */
export function formatElapsed(ms) {
	if (typeof ms !== "number" || !Number.isFinite(ms) || ms <= 0) return "0:00";
	const totalSeconds = Math.floor(ms / 1000);
	const seconds = totalSeconds % 60;
	if (totalSeconds < 3600) return `${Math.floor(totalSeconds / 60)}:${String(seconds).padStart(2, "0")}`;
	const minutes = Math.floor((totalSeconds % 3600) / 60);
	return `${Math.floor(totalSeconds / 3600)}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

/**
 * True only for server folders named chat-<digits> (chats without a real folder). The single
 * owner of the /^chat-\d+$/ rule (2026-12-18 FO T2: app.js had its own folderLabel copy plus two
 * inline regexes; all now route here). Note a real folder literally named "Unfiled" is NOT matched.
 */
export function isUnfiledFolder(folder) {
	return typeof folder === "string" && /^chat-\d+$/.test(folder);
}

/**
 * Folder label for the header crumb: chats without a real folder sit in server folders named
 * chat-<digits> and read "Unfiled" (see isUnfiledFolder); any other non-empty string is shown
 * as-is, and anything else is null (no crumb).
 */
export function folderLabelText(folder) {
	if (typeof folder !== "string" || !folder) return null;
	return isUnfiledFolder(folder) ? "Unfiled" : folder;
}

/**
 * Usage-tab rows ([{label, value}]) for a stats payload, in Context/Input/Output/Cache read/Cache
 * written/Cost/Last response order — or [] when there is nothing to show (the caller then shows its
 * empty-usage line). Zero rows are omitted as in chatStatsText ("in", "cache-r", "$…" parts):
 * a token row needs its value > 0, cost needs costUsd > 0, and there is no context row without a
 * usable context fill — except the Cache read row, which also appears (as "0 (0.0% hit)") when
 * cacheHitRate is non-null despite cacheRead 0, mirroring the footer's independent hit part. Two guards follow chatStatsText's tooltip lines where the row shapes differ
 * from its footer parts: the Context row is gated on contextRing being computable (its stricter
 * finite-number guard, rather than chatStatsText's looser typeof/>0 check, which would admit
 * negative/NaN/Infinity token counts), and the Last response row appears whenever formatTps yields
 * a rate, with the "N tok in Ts ·" detail only when both lastOutputTokens and lastDurationMs are
 * positive — chatStatsText's bare "Last response 12 tok/s" precedent.
 */
export function usageRows(stats) {
	if (!stats || typeof stats !== "object") return [];
	const rows = [];
	const ring = contextRing(stats);
	if (ring.fraction !== null) {
		const win = stats.contextWindow > 0 ? ` · window ${formatTokens(stats.contextWindow)}` : "";
		rows.push({ label: "Context", value: `~${formatTokens(stats.contextTokens)} of ${formatTokens(stats.contextLimit)} · ${ring.pctText}${win}` });
	}
	if (stats.input > 0) rows.push({ label: "Input", value: formatTokens(stats.input) });
	if (stats.output > 0) rows.push({ label: "Output", value: formatTokens(stats.output) });
	const hit = cacheHitRate(stats);
	if (stats.cacheRead > 0 || hit !== null) {
		const read = stats.cacheRead > 0 ? formatTokens(stats.cacheRead) : "0";
		rows.push({ label: "Cache read", value: `${read}${hit !== null ? ` (${hit.toFixed(1)}% hit)` : ""}` });
	}
	if (stats.cacheWrite > 0) rows.push({ label: "Cache written", value: formatTokens(stats.cacheWrite) });
	if (stats.costUsd > 0) rows.push({ label: "Cost", value: `$${Number(stats.costUsd).toFixed(3)}` });
	const tps = formatTps(stats.outputTps);
	if (tps !== null) {
		const detail =
			(stats.lastOutputTokens || 0) > 0 && (stats.lastDurationMs || 0) > 0
				? `${formatTokens(stats.lastOutputTokens)} tok in ${(Number(stats.lastDurationMs) / 1000).toFixed(1)}s · `
				: "";
		rows.push({ label: "Last response", value: `${detail}${tps} tok/s` });
	}
	return rows;
}
