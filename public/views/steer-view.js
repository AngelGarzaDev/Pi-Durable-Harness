// Pure helpers for the queued-message cards (SQ): messages sent while a run is busy wait in the server's
// pi.inbox and are sent here as `queued: [{ text, kind, id? }]` on every view. A steer joins after the current
// tool step; a follow-up runs after the current answer. The card disappears in the same view whose transcript
// gains the entry, so there is never a duplicate. Text is rendered with textContent only (never HTML) and
// truncated here, in the browser, so a long queued message cannot stretch the layout.
// A card whose item carries a numeric submission `id` also gets a Delete button: clicking it sends
// queuedDeleteMessage(id) and the server withdraws that one queued submission from the open chat's inbox
// (src/server.ts `queued-delete`). The card is not removed optimistically — it leaves with the next view,
// whose `queued` list no longer carries the item, exactly as it arrived.

// Display-only: a spoken (voice) queued message carries the [Voice] marker line, which is never shown
// on a card or restored into the composer (same rule as the transcript, spoken-view.js). The server-side
// text is untouched — queuedSteerNowText resubmits the full text, marker included.
import { stripVoiceMarker } from "./spoken-view.js";

export const QUEUED_STEER_LABEL = "Queued — will join after the current step";
export const QUEUED_FOLLOWUP_LABEL = "Queued — will run after the current answer";
// A background delegate's report (server-tagged delegateReport): not the user's message, and the
// agent has not received it yet — it is delivered as a steer after the current step (or, if
// the chat was idle when the subagent finished, it was placed at once and starts a new run, so no
// card sat here). It carries no Delete button: withdrawing it would lose the subagent's answer,
// which is also in the child chat.
export const QUEUED_DELEGATE_REPORT_LABEL = "Subagent response queued — the agent receives it after the current step";
// A delegate report held behind an explicit Stop (bug E): the run is not coming to receive it after a
// step — the chat is stopped/idle — so it waits until the user delivers it with Deliver now.
export const QUEUED_DELEGATE_HELD_LABEL = "Subagent response held — you stopped the run; deliver it when ready";
export const QUEUED_PREVIEW_MAX = 280;

export function queuedLabel(kind) {
	if (kind === "steer") return QUEUED_STEER_LABEL;
	if (kind === "followUp") return QUEUED_FOLLOWUP_LABEL;
	return null;
}

export function queuedPreview(text, max = QUEUED_PREVIEW_MAX) {
	if (typeof text !== "string") return null;
	const clean = stripVoiceMarker(text).replace(/\s+/g, " ").trim(); // one line: queued cards clamp to a single line (app.css .queued-text)
	if (clean === "") return null;
	if (clean.length <= max) return clean;
	return clean.slice(0, max - 1) + "…";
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
		const held = item.delegateReport === true && item.held === true;
		const label = item.delegateReport === true ? (held ? QUEUED_DELEGATE_HELD_LABEL : QUEUED_DELEGATE_REPORT_LABEL) : queuedLabel(item.kind);
		const text = queuedPreview(item.text);
		if (label === null || text === null) continue;
		const card = { label, text, kind: item.kind };
		// A delegate report never carries its submission id, so renderQueued shows it no Delete button
		// (the server also withholds the id; belt and braces, since the card shape is the only defence
		// if a stale server build tags a report without dropping the id).
		if (item.delegateReport !== true && Number.isInteger(item.id) && item.id > 0) card.id = item.id;
		// Held only for a delegate report the server flagged held; the property stays absent otherwise
		// (a stray held flag on a user item, or a non-boolean one, is ignored).
		if (held) card.held = true;
		out.push(card);
	}
	return out;
}

// The WS message that deletes one queued message by its submission id, or null when the id cannot name
// one (the card then shows no Delete button at all). The server re-checks the id against the open chat's
// current queued list and scopes the withdrawal to that chat before acting.
export function queuedDeleteMessage(id) {
	if (!Number.isInteger(id) || id <= 0) return null;
	return { type: "chat.queued-delete", id };
}

// The WS message that steers one queued message now, by the same validation as queuedDeleteMessage:
// null when the id cannot name a queued submission (the card then shows no Steer now button at all).
// The server re-checks the id against the open chat's current queued list and resubmits the full
// server-side text, never the card's truncated preview (Card 3C).
export function queuedSteerNowMessage(id) {
	if (!Number.isInteger(id) || id <= 0) return null;
	return { type: "chat.queued-steer-now", id };
}

// The WS message that delivers a held delegate report now, or null unless the card is held. Deliberately
// chat-scoped with no submission id (reports carry none): the server delivers the whole held inbox of the
// open chat via a continue, after re-checking it is still held there.
export function queuedDeliverNowMessage(card) {
	return card?.held === true ? { type: "chat.queued-deliver-now" } : null;
}

// The composer value after a failed steer-now resubmit (Card 2D, bug 12): the server returns the full
// withdrawn queued text in the error's restoreText, and the browser merges it above whatever the user
// has typed since — restored first, then the current typing verbatim, so nothing they typed is clobbered.
// Non-string inputs are treated as "" (the wire and the composer are never trusted to be strings), and
// an empty restored text leaves the current composer value unchanged.
export function restoredComposerValue(current, restored) {
	const cur = typeof current === "string" ? current : "";
	const res = stripVoiceMarker(typeof restored === "string" ? restored : "");
	if (res === "") return cur;
	if (cur.trim() !== "") return res + "\n\n" + cur;
	return res;
}
