// Pill labels for system entries in the transcript. Pure functions, so tests can load this file without a browser.

import { reviewLine } from "./review-view.js";
import { keepGoingLine } from "./keep-going-view.js";
import { turnLimitLine } from "./turn-limit-view.js";
import { billionContextLine } from "./billion-context-view.js";
import { pillKindFor } from "./kind-view.js";

export const COMPACTION_KIND = "pi.compaction";

const PILL_LABELS = new Map([
	["pi.compaction", "Older history folded"],
	["answer-review", "Review"],
	["keep-going-stop", "Keep going"],
	["turn-limit-check", "Turn limit"],
	["model-error", "Model error"],
	["bc.fold", "Older history folded"],
	["bc.unfold", "History unfolded"],
]);

// Short plain label for a system entry kind. Unknown kinds get a generic label: never the raw kind.
export function pillLabel(kind) {
	return PILL_LABELS.get(kind) ?? "System event";
}

// WA-5 fold band headline: range + entry count from the fold's own data, plus the folded
// token mass when the entry carries it (sourceTokens on fold data). Pure; tolerates odd data.
export function foldBandText(entry) {
	const d = entry?.data ?? {};
	const start = typeof d.startRef === "string" && d.startRef ? d.startRef : "";
	const end = typeof d.endRef === "string" && d.endRef ? d.endRef : "";
	const range = start && end && start !== end ? `${start}–${end}` : start || end;
	const count = Array.isArray(d.refs) ? d.refs.length : typeof d.count === "number" ? d.count : null;
	const tokens = typeof d.sourceTokens === "number" && Number.isFinite(d.sourceTokens) ? Math.round(d.sourceTokens) : null;
	const grouped = (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
	const metaParts = [];
	if (range) metaParts.push(range);
	if (count !== null) metaParts.push(count === 1 ? "1 entry" : `${grouped(count)} entries`);
	if (tokens !== null) {
		if (tokens >= 999500) {
			const m = (tokens / 1e6).toFixed(1).replace(/\.0$/, "");
			metaParts.push(`~${m}M tokens folded`);
		} else if (tokens >= 1000) metaParts.push(`~${Math.round(tokens / 1000)}k tokens folded`);
		else metaParts.push(`~${tokens} tokens folded`);
	}
	return { head: "History folded", meta: metaParts.join(" · ") };
}

// The pill for a transcript entry: a short label plus, where the entry already has a transcript
// line, that line as the detail. Returns null for entries that are not shown as a pill.
export function pillFor(entry) {
	const review = reviewLine(entry);
	if (review !== null) {
		const verdict = entry.data?.verdict;
		if (verdict === "pass") return { kind: "event", tone: "ok", text: "Review passed", detail: review };
		if (verdict === "fail") return { kind: "event", tone: "fail", text: "Review failed — answer sent back", detail: review };
		return { kind: "event", tone: "muted", text: "Review could not run", detail: review };
	}
	const turnLimit = turnLimitLine(entry);
	if (turnLimit !== null) {
		const verdict = entry.data?.verdict;
		if (verdict === "stuck" || verdict === "deterministic" || verdict === "cap" || verdict === "error") return { kind: "event", tone: "fail", text: "Stopped at the turn limit", detail: turnLimit };
		if (verdict === "superseded") return { kind: "event", tone: "muted", text: "Turn limit check finished", detail: turnLimit };
		return { kind: "event", tone: "muted", text: "Turn limit reached — continuing", detail: turnLimit };
	}
	const keepGoing = keepGoingLine(entry);
	if (keepGoing !== null) return { kind: "event", tone: "muted", text: "Keep going stopped", detail: keepGoing };
	const billionContext = billionContextLine(entry);
	if (billionContext !== null) {
		let text;
		if (entry.kind === "bc.fold") {
			text = foldBandText(entry);
		} else if (entry.kind === "bc.unfold") {
			text = "History unfolded";
		} else {
			text = pillLabel(entry.kind);
		}
		return { kind: pillKindFor(entry.kind), tone: "muted", text, detail: billionContext };
	}
	if (entry?.kind === COMPACTION_KIND) {
		return { kind: "fold", tone: "muted", text: foldBandText(entry), detail: typeof entry.data?.summary === "string" ? entry.data.summary : null };
	}
	if (entry?.kind === "model-error") {
		const d = entry.data ?? {};
		const detail = typeof d.detail === "string" && d.detail ? d.detail : typeof d.reason === "string" && d.reason ? d.reason : null;
		return { kind: "event", tone: "fail", text: "Model error", detail };
	}
	if (typeof entry?.kind === "string" && !(Array.isArray(entry.model) && entry.model.length > 0)) {
		return { kind: "event", tone: "muted", text: pillLabel(entry.kind), detail: null };
	}
	return null;
}
