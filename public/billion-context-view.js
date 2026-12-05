// Transcript lines for billion-context folds (BC8). Pure functions, so tests can load this file without a browser.
// PORT: the kernel shows folds in its own panel; here a fold is one line in the transcript.

export const FOLD_KIND = "bc.fold";
export const UNFOLD_KIND = "bc.unfold";
export const BILLION_CONTEXT_CREDIT = "Built on billion-context (MIT) by ranxianglei, https://github.com/ranxianglei/billion-context";

// A fold entry: { startRef, endRef, refs, summary }. Shows the covered range and the summary the model now sees.
export function foldLine(entry) {
	if (!entry || entry.kind !== FOLD_KIND) return null;
	const d = entry.data ?? {};
	const range = d.startRef === d.endRef ? d.startRef : `${d.startRef}–${d.endRef}`;
	const count = Array.isArray(d.refs) ? d.refs.length : 0;
	return `Folded ${range} (${count} ${count === 1 ? "entry" : "entries"}). Summary: ${d.summary ?? ""}`;
}

// An unfold entry: { fold, refs }. The originals are back in the model's view.
export function unfoldLine(entry) {
	if (!entry || entry.kind !== UNFOLD_KIND) return null;
	const refs = Array.isArray(entry.data?.refs) ? entry.data.refs : [];
	const range = refs.length ? `${refs[0]}–${refs[refs.length - 1]}` : "";
	return `Unfolded ${range}: the original messages are back in view.`;
}

// The line to show for a fold or unfold entry, or null for any other entry.
export function billionContextLine(entry) {
	return foldLine(entry) ?? unfoldLine(entry);
}
