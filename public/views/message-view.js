// Above-composer notice durations and dedupe. Pure helper, so tests can load this file without a browser.
// A transient notice lasts 15 seconds; a FAILURE notice never expires on a timer (Infinity, VF1) — it
// stays until clicked away or replaced/cleared by a later view, so an error cannot vanish unread. The
// same notice re-sent on every view keeps showing, a dismissed FAILURE notice stays dismissed until its
// text changes (transients just hide), and an empty notice clears the shown notice and only that
// conversation's dismissed memory (forgetDismissedFor), so other chats' dismissals survive.

export const MESSAGE_MS = { transient: 15000, failure: Infinity };

export function messageDuration(kind) {
	return Object.hasOwn(MESSAGE_MS, kind) ? MESSAGE_MS[kind] : MESSAGE_MS.transient;
}

export function noticeKey(kind, conversationId, text) {
	if (typeof text !== "string" || !text) return null;
	return `${kind ?? "transient"}:${conversationId ?? ""}:${text}`;
}

export function noticeAction(key, shownKey, dismissedKeys) {
	if (!key) return "clear";
	if (dismissedKeys?.has?.(key)) return "suppress";
	if (key === shownKey) return "keep";
	return "show";
}

export function forgetDismissedFor(dismissedKeys, kind, conversationId) {
	if (dismissedKeys === null || dismissedKeys === undefined) return;
	const prefix = `${kind ?? "transient"}:${conversationId ?? ""}:`;
	for (const key of [...dismissedKeys]) {
		if (typeof key === "string" && key.startsWith(prefix)) dismissedKeys.delete(key);
	}
}
