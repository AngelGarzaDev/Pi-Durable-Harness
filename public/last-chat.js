// Last open chat, per browser. Pure helpers so the restore decision can be unit-tested.
// app.js saves the server-confirmed open chat id under LAST_CHAT_KEY (localStorage, this browser only)
// and, on the first chat list after a page load, asks lastChatDecision what to do: reopen the saved
// chat, keep the chat that is already open, or forget the saved id (the chat was deleted/hidden since).

export const LAST_CHAT_KEY = "pdw-last-chat";

// Reads a saved value. Only a plain non-negative integer id counts; anything else is no saved chat.
export function parseLastChatId(raw) {
	if (raw === null || raw === undefined) return null;
	const text = String(raw).trim();
	if (!/^\d+$/.test(text)) return null;
	const id = Number(text);
	return Number.isSafeInteger(id) ? id : null;
}

const sameId = (a, b) =>
	a !== null && a !== undefined && b !== null && b !== undefined && String(a) === String(b);

// savedId: parseLastChatId result (number or null). openId: chat currently open in the page, if any.
// mainId: the main chat id from the chat list (the server auto-opens it on each new socket, so being
// on main at decision time means the person has not opened anything yet). chats: the chat list just
// received; a saved chat missing from it was deleted or hidden and must not be reopened.
export function lastChatDecision(savedId, openId, mainId, chats) {
	if (savedId === null || savedId === undefined) return { action: "none" };
	// The person already opened a different chat before the list arrived: keep their choice.
	if (openId !== null && openId !== undefined && !sameId(openId, mainId) && !sameId(openId, savedId)) {
		return { action: "save-open" };
	}
	const available = Array.isArray(chats) && chats.some((c) => sameId(c?.id, savedId));
	if (!available) return { action: "forget" };
	if (sameId(openId, savedId)) return { action: "save-open" };
	return { action: "open", id: savedId };
}
