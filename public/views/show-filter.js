// Show filter (WA-7): pure mode/key helpers. The mode is stored per chat in localStorage
// (guarded at the call sites in app.js) and applied as a class on #transcript; CSS hides
// kinds per mode, so switching never re-renders.
export const SHOW_MODES = ["everything", "conversation", "problems"];

export function normalizeShowMode(v) {
	return SHOW_MODES.includes(v) ? v : "everything";
}

export function showFilterKey(chatId) {
	return `showfilter:${chatId}`;
}

// EVERYTHING-OPEN (OPEN-1): transcript boxes — work runs, tool rows, event pills, fold
// summaries, subagent reports — start expanded while the mode is Everything. This is a
// creation-time default only: switching modes never re-renders (see header), and a manual
// toggle in app.js still wins for runs/tool rows via the closed sets in state.js. Thinking
// rows predate this helper: they always start open and CSS hides them outside Everything.
export function boxesExpandedByDefault(mode) {
	return normalizeShowMode(mode) === "everything";
}

export function showFilterClass(mode) {
	return `show-${normalizeShowMode(mode)}`;
}

export function readShowMode(storage, chatId) {
	try {
		return normalizeShowMode(storage?.getItem(showFilterKey(chatId)));
	} catch {
		return "everything";
	}
}

export function writeShowMode(storage, chatId, mode) {
	try {
		storage?.setItem(showFilterKey(chatId), normalizeShowMode(mode));
	} catch {
		/* storage may be blocked; the filter still applies for this session */
	}
}
