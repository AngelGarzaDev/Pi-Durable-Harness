// Width of the chats sidebar, in pixels. Pure helpers so the rules can be unit-tested.
// The sidebar can be dragged between MIN and MAX; anything saved outside that range is clamped.

export const CHAT_WIDTH_KEY = "chatsWidth";
export const CHAT_WIDTH_DEFAULT = 272; // 17rem at the default 16px root size
export const CHAT_WIDTH_MIN = 192; // 12rem
export const CHAT_WIDTH_MAX = 512; // 32rem
export const CHAT_WIDTH_STEP = 16; // one arrow-key press, 1rem

export function clampChatWidth(value) {
	const n = Number(value);
	if (!Number.isFinite(n)) return CHAT_WIDTH_DEFAULT;
	return Math.min(CHAT_WIDTH_MAX, Math.max(CHAT_WIDTH_MIN, Math.round(n)));
}

// Reads a saved value. Missing, empty or non-numeric values fall back to the default.
export function parseChatWidth(raw) {
	if (raw === null || raw === undefined || String(raw).trim() === "") return CHAT_WIDTH_DEFAULT;
	return clampChatWidth(raw);
}
