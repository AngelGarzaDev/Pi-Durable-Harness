// Pure helpers for the queued-message cards (SQ): messages sent while a run is busy wait in the server's
// pi.inbox and are sent here as `queued: [{ text, kind, id? }]` on every view. A steer joins after the current
// tool step; a follow-up runs after the current answer. The card disappears in the same view whose transcript
// gains the entry, so there is never a duplicate. Text is rendered with textContent only (never HTML) and
// truncated here, in the browser, so a long queued message cannot stretch the layout.
// A card whose item carries a numeric submission `id` also gets a Delete button: clicking it sends
// queuedDeleteMessage(id) and the server withdraws that one queued submission from the open chat's inbox
// (src/server.ts `queued-delete`). The card is not removed optimistically — it leaves with the next view,
// whose `queued` list no longer carries the item, exactly as it arrived.

export const QUEUED_STEER_LABEL = "Queued — will join after the current step";
export const QUEUED_FOLLOWUP_LABEL = "Queued — will run after the current answer";
export const QUEUED_PREVIEW_MAX = 280;

export function queuedLabel(kind) {
	if (kind === "steer") return QUEUED_STEER_LABEL;
	if (kind === "followUp") return QUEUED_FOLLOWUP_LABEL;
	return null;
}

export function queuedPreview(text, max = QUEUED_PREVIEW_MAX) {
	if (typeof text !== "string" || text === "") return null;
	if (text.length <= max) return text;
	return text.slice(0, max - 1) + "…";
}

// Normalises the server list into render-ready cards, tolerating odd shapes (the server extractor already
// filters, but the browser never trusts the wire). A positive-integer submission id is carried through so
// the card can offer Delete for exactly that message; anything else (missing, string, 0, fractional) leaves
// the card undeletable rather than guessing an identity.
export function queuedCards(list) {
	if (!Array.isArray(list)) return [];
	const out = [];
	for (const item of list) {
		if (!item || typeof item !== "object") continue;
		const label = queuedLabel(item.kind);
		const text = queuedPreview(item.text);
		if (label === null || text === null) continue;
		const card = { label, text, kind: item.kind };
		if (Number.isInteger(item.id) && item.id > 0) card.id = item.id;
		out.push(card);
	}
	return out;
}

// The WS message that deletes one queued message by its submission id, or null when the id cannot name
// one (the card then shows no Delete button at all). The server re-checks the id against the open chat's
// current queued list and scopes the withdrawal to that chat before acting.
export function queuedDeleteMessage(id) {
	if (!Number.isInteger(id) || id <= 0) return null;
	return { type: "queued-delete", id };
}
