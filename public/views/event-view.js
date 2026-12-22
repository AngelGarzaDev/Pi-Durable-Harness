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
	["bc.fold", "Older history folded"],
	["bc.unfold", "History unfolded"],
]);

// Short plain label for a system entry kind. Unknown kinds get a generic label: never the raw kind.
export function pillLabel(kind) {
	return PILL_LABELS.get(kind) ?? "System event";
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
			const count = Array.isArray(entry.data?.refs) ? entry.data.refs.length : 0;
			text = `Older history folded · ${count} ${count === 1 ? "entry" : "entries"}`;
		} else if (entry.kind === "bc.unfold") {
			text = "History unfolded";
		} else {
			text = pillLabel(entry.kind);
		}
		return { kind: pillKindFor(entry.kind), tone: "muted", text, detail: billionContext };
	}
	if (entry?.kind === COMPACTION_KIND) {
		return { kind: "fold", tone: "muted", text: "Older history folded", detail: typeof entry.data?.summary === "string" ? entry.data.summary : null };
	}
	if (typeof entry?.kind === "string" && !(Array.isArray(entry.model) && entry.model.length > 0)) {
		return { kind: "event", tone: "muted", text: pillLabel(entry.kind), detail: null };
	}
	return null;
}
