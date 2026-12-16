// Shortening of long tool-call and tool-result text in the transcript. Pure functions, so tests can load this file without a browser.

export const COLLAPSE_MAX_LINES = 8;
export const COLLAPSE_MAX_CHARS = 500;

/**
 * Decides whether a tool text block is shown in full or as a preview.
 * The preview keeps the first maxLines lines and at most maxChars characters.
 * Returns { collapsed, preview, lines, chars }: lines and chars are the size of the full text.
 */
export function collapsePlan(text, { maxLines = COLLAPSE_MAX_LINES, maxChars = COLLAPSE_MAX_CHARS } = {}) {
	const full = String(text ?? "");
	const lines = full.split("\n").length;
	const chars = full.length;
	if (lines <= maxLines && chars <= maxChars) return { collapsed: false, preview: full, lines, chars };
	let preview = full.split("\n").slice(0, maxLines).join("\n");
	if (preview.length > maxChars) preview = preview.slice(0, maxChars);
	return { collapsed: true, preview, lines, chars };
}

/** Label of the button that expands a collapsed block. */
export function expandLabel(plan) {
	return `Show all (${plan.lines} ${plan.lines === 1 ? "line" : "lines"}, ${plan.chars} chars)`;
}

/** The one-line text shown on a closed tool row: the first non-empty line, trimmed and cut to max characters. */
export function toolSummary(text, max = 160) {
	const line = String(text ?? "").split("\n").map((l) => l.trim()).find((l) => l) ?? "";
	return line.length > max ? line.slice(0, max) + "…" : line;
}

/**
 * REA Evidence id in a tool result, if present. REA returns structuredContent with evidence_id;
 * in the transcript that arrives as text (JSON or a line like `evidence_id: rea_...`).
 * Returns the id (capped, so a huge blob cannot inject markup-sized text) or null.
 */
export function extractEvidenceId(text) {
	const s = String(text ?? "");
	const m = s.match(/"?evidence_id"?\s*[:=]\s*"?([A-Za-z0-9][A-Za-z0-9._-]{1,120})/i);
	return m ? m[1] : null;
}
