// Shortening of long tool-call and tool-result text in the transcript. Pure functions, so tests can load this file without a browser.
// (collapsePlan/expandLabel lived here until the GUI audit: no production caller — tool rows render
// the full text inside a <details> — so the dead preview helpers and their tests were removed.)

/** The one-line text shown on a closed tool row: the first non-empty line, trimmed and cut to max characters. Never splits a surrogate pair. */
export function toolSummary(text, max = 160) {
	const line = String(text ?? "").split("\n").map((l) => l.trim()).find((l) => l) ?? "";
	if (line.length <= max) return line;
	let cut = line.slice(0, max);
	const last = cut.charCodeAt(cut.length - 1);
	if (last >= 0xd800 && last <= 0xdbff) cut = cut.slice(0, -1); // trailing high surrogate: its pair fell past the cut
	return cut + "…";
}

/**
 * REA Evidence id in a tool result, if present. REA returns structuredContent with evidence_id;
 * in the transcript that arrives as text (JSON or a line like `evidence_id: rea_...`).
 * Returns the id (capped at 121 chars, so a huge blob cannot inject markup-sized text) or null.
 * An over-long candidate yields null rather than a silently truncated wrong id, and the key must
 * stand alone: `xevidence_id:` / `my_evidence_id:` inside a longer word do not match.
 */
export function extractEvidenceId(text) {
	const s = String(text ?? "");
	const m = s.match(/"?\bevidence_id"?\s*[:=]\s*"?([A-Za-z0-9][A-Za-z0-9._-]*)/i);
	if (!m || m[1].length > 121) return null;
	return m[1];
}
