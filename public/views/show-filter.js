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
