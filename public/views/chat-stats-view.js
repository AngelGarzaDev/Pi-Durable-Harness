// Chat footer statistics (pure formatting, Pi-Agent style): cumulative tokens in/out/cache-r/cache-w,
// hit rate, cost, ctx fill, and the last response's tok/s — the visible footer is abbreviated at the
// owner's request (superseding the plain-words D5 decision for the footer only); the tooltip still
// spells these out in full. Zero-valued parts are omitted; nothing is shown for a chat with no usage
// yet. The hit rate is cumulative over the chat's billed totals (cacheRead / prompt tokens), like Pi
// Agent's /session view — its footer CH is the latest message only,
// which jumps around too much here. The tok/s is likewise the newest completed response only (the server
// sends it as `outputTps`, with `lastOutputTokens`/`lastDurationMs` behind it for the tooltip); a
// cumulative average would need per-response timings the cumulative ledger does not keep.

/** Pi-style token counts: 999, 1.2k, 12k, 1.2M, 12M. */
export function formatTokens(count) {
	const n = Number(count) || 0;
	if (n < 1000) return String(Math.round(n));
	if (n < 10000) return `${(n / 1000).toFixed(1)}k`;
	if (n < 1000000) return `${Math.round(n / 1000)}k`;
	if (n < 10000000) return `${(n / 1000000).toFixed(1)}M`;
	return `${Math.round(n / 1000000)}M`;
}

function int(count) {
	return Math.round(Number(count) || 0).toLocaleString("en-US");
}

/** Cumulative cache hit rate in percent, or null when no prompt tokens have been billed yet. */
export function cacheHitRate(s) {
	const prompt = (Number(s?.input) || 0) + (Number(s?.cacheRead) || 0) + (Number(s?.cacheWrite) || 0);
	return prompt > 0 ? (100 * (Number(s.cacheRead) || 0)) / prompt : null;
}

/** Tok/s display value: one decimal under 10 tok/s, whole tok/s at or above it; null when not a positive finite rate. */
export function formatTps(tps) {
	const n = Number(tps);
	if (!Number.isFinite(n) || n <= 0) return null;
	return n < 10 ? n.toFixed(1) : String(Math.round(n));
}

/**
 * Context-fill level for colouring the ctx percentage, classified against the nudge thresholds the server
 * sends in the payload (`nudgeGentle`/`nudgeEmergency`, fractions of contextLimit, sourced from
 * GENTLE_AT/EMERGENCY_AT in src/billion-context/nudge.ts — the levels that trigger a billion-context nudge).
 * No thresholds are hardcoded here: retuning the nudge levels on the server moves these colours with them.
 * Returns "ok" | "gentle" | "emergency", or null when there is no context fill or no usable thresholds
 * (malformed/reversed thresholds colour nothing rather than guessing). Boundaries match nudgeText: at the
 * gentle level is "gentle", at the emergency level is "emergency".
 */
export function contextLevel(s) {
	if (!s || typeof s.contextTokens !== "number" || !(s.contextLimit > 0)) return null;
	const gentle = Number(s.nudgeGentle);
	const emergency = Number(s.nudgeEmergency);
	if (!Number.isFinite(gentle) || !Number.isFinite(emergency) || gentle <= 0 || emergency <= gentle) return null;
	const ratio = s.contextTokens / s.contextLimit;
	if (ratio >= emergency) return "emergency";
	if (ratio >= gentle) return "gentle";
	return "ok";
}

/**
 * Locked-chat notice for a stats payload, or null when the chat is not enforcement-locked
 * (TOOL-LOSS Card 4). The server sets `enforcement` on the stats payload while the fold-only
 * lock is active; app.js renders this text with an Unlock button. Pure: no DOM here.
 */
export function enforcementNotice(s) {
	if (!s || typeof s !== "object" || !s.enforcement?.locked) return null;
	return {
		text: s.enforcement.stopped
			? "Context enforcement stopped: tools limited to folding tools."
			: "Context enforcement: tools limited to folding tools until compaction/folding frees space.",
		stopped: s.enforcement.stopped === true,
	};
}

/**
 * Footer text + tooltip for a stats payload ({input, output, cacheRead, cacheWrite, costUsd,
 * contextTokens, contextLimit, contextWindow, nudgeGentle, nudgeEmergency, outputTps,
 * lastOutputTokens, lastDurationMs}), or null when there is nothing to show. ctx % is against the
 * chat's context limit (the operative cap here), not the model window, and the limit is shown right
 * after the % (`ctx 6.2%/200k`). `segments` splits the text so the caller can colour just the
 * percentage: [{text}, {text: "ctx "}, {text: "6.2%", level}, {text: "/200k"}]. The `level` stays
 * on the %-only segment (app.js showChatStats turns just that segment into the coloured span), so the
 * plain "ctx" word lives in the preceding segment rather than widening the coloured one.
 */
export function chatStatsText(s) {
	if (!s || typeof s !== "object") return null;
	const parts = [];
	if (s.input > 0) parts.push(`${formatTokens(s.input)} in`);
	if (s.output > 0) parts.push(`${formatTokens(s.output)} out`);
	if (s.cacheRead > 0) parts.push(`${formatTokens(s.cacheRead)} cache-r`);
	if (s.cacheWrite > 0) parts.push(`${formatTokens(s.cacheWrite)} cache-w`);
	const rate = cacheHitRate(s);
	if (rate !== null) parts.push(`hit ${rate.toFixed(1)}%`);
	if (s.costUsd > 0) parts.push(`$${Number(s.costUsd).toFixed(3)}`);
	const tps = formatTps(s.outputTps);
	if (tps !== null) parts.push(`${tps} tok/s`);
	const hasContext = typeof s.contextTokens === "number" && s.contextLimit > 0;
	const pct = hasContext ? `${((100 * s.contextTokens) / s.contextLimit).toFixed(1)}%` : null;
	const level = hasContext ? contextLevel(s) : null;
	if (!parts.length && !hasContext) return null;

	const lines = [];
	if (typeof s.contextTokens === "number" && s.contextLimit > 0) {
		const window = s.contextWindow > 0 ? ` (model window ${formatTokens(s.contextWindow)})` : "";
		lines.push(`Context ~${formatTokens(s.contextTokens)} of ${formatTokens(s.contextLimit)} limit${window}`);
	}
	lines.push(`Input ${int(s.input)} · Output ${int(s.output)}`);
	if ((s.cacheRead || 0) > 0 || (s.cacheWrite || 0) > 0) {
		lines.push(`Cache read ${int(s.cacheRead)}${rate !== null ? ` (${rate.toFixed(1)}% hit)` : ""} · written ${int(s.cacheWrite)}`);
	}
	lines.push(`Cost $${(Number(s.costUsd) || 0).toFixed(3)}`);
	if (tps !== null) {
		const detail = (s.lastOutputTokens || 0) > 0 && (s.lastDurationMs || 0) > 0 ? ` ${int(s.lastOutputTokens)} tok in ${(Number(s.lastDurationMs) / 1000).toFixed(1)}s ·` : "";
		lines.push(`Last response${detail} ${tps} tok/s`);
	}
	const segments = [];
	if (parts.length) segments.push({ text: parts.join(" ") });
	if (hasContext) {
		if (segments.length) segments.push({ text: " " });
		segments.push({ text: "ctx " });
		segments.push(level ? { text: pct, level } : { text: pct });
		segments.push({ text: `/${formatTokens(s.contextLimit)}` });
	}
	return { text: segments.map((seg) => seg.text).join(""), title: lines.join("\n"), segments, contextLevel: level, contextPercent: pct };
}
