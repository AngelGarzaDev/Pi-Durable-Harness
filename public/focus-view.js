// Focus mode (single chat): a browser-only view preference, like the read-aloud choice. app.js
// saves "1"/"0" under FOCUS_KEY in localStorage; index.html hides the chats bar, splitter and
// header under body.focus-mode and widens the transcript column. Pure helpers so the preference
// parse, the background-waiting count behind the exit button's dot, and the Esc-to-exit guard
// can be unit-tested.

export const FOCUS_KEY = "pdw-focus-mode";

export function parseFocusMode(raw) {
	return raw === "1";
}

const pending = (entry) => (Array.isArray(entry?.questions) && entry.questions.length > 0) || (Array.isArray(entry?.pushes) && entry.pushes.length > 0);

// How many chats other than the open one are waiting for the user's input (a parked question or
// push), from the server attention map. In focus mode the sidebar dots are hidden, so this count
// drives the blinking dot (and aria-label) on the exit-focus button instead.
export function backgroundWaitingCount(attentionById, openId) {
	if (!attentionById || typeof attentionById !== "object" || Array.isArray(attentionById)) return 0;
	let n = 0;
	for (const [id, entry] of Object.entries(attentionById)) {
		if (openId !== null && openId !== undefined && String(id) === String(openId)) continue;
		if (pending(entry)) n += 1;
	}
	return n;
}

// Esc exits focus mode only when it would not steal the key from whatever has focus: never while
// a dialog is open (Esc closes the dialog) and never from a text field or select (the composer,
// a question's own-answer box, settings inputs), where Esc belongs to the field.
export function escapeExitsFocus(evt) {
	if (!evt || evt.key !== "Escape" || evt.dialogOpen || evt.contentEditable) return false;
	const tag = String(evt.tagName ?? "").toUpperCase();
	return tag !== "INPUT" && tag !== "TEXTAREA" && tag !== "SELECT";
}
