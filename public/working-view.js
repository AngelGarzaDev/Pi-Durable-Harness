// Browser side of the working indicator. Pure helpers, so tests can load this file without a browser.
// The server sends `working` (a label string, or null when idle) with every view, computed from pi.live.run.
// The page only shows or hides the indicator from that label; there is no local timer or optimistic flag,
// so it cannot stay on after the run ends, is aborted, or the chat switches.

export const WORKING_FALLBACK = "Working…";

// The text to show for a server working label. Anything that is not a non-empty string means idle.
export function workingText(label) {
	return typeof label === "string" && label.trim() ? label : null;
}
