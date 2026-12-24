// Kind tags for transcript blocks (WORKAREA WA-1): every item carries one `kind`, rendered as a
// `kind-<kind>` class (plus a gutter icon from kind-icons.js), so each kind of line is told apart
// by icon AND shape AND colour, never colour alone. Pure functions, so tests can load this file
// without a browser. The colour tokens live in public/app.css (`--k-<kind>` + `--k-<kind>-tint`).

export const KINDS = ["you", "steer", "spoken", "answer", "question", "note", "thinking", "work", "subagent", "fold", "event", "error"];

// The CSS token each kind's colour comes from (attn is the shared needs-you orange, WA-6).
export const KIND_TOKEN_VARS = {
	you: "--k-you",
	steer: "--k-steer",
	spoken: "--k-spoken",
	answer: "--k-answer",
	question: "--k-question",
	note: "--k-note",
	thinking: "--k-thinking",
	work: "--k-work",
	subagent: "--k-subagent",
	fold: "--k-fold",
	event: "--k-event",
	error: "--k-error",
	attn: "--k-attn",
};

// The block class for a kind; anything unknown reads as a plain event.
export function kindClass(kind) {
	return KINDS.includes(kind) ? `kind-${kind}` : "kind-event";
}

// A user entry: spoken messages carry the [Voice] marker line (see spoken-view.js).
export function kindForUser(rawText) {
	return typeof rawText === "string" && rawText.startsWith("[Voice]\n") ? "spoken" : "you";
}

// Assistant text: the final reply is the answer; interim commentary is a note.
export function kindForAssistantPhase(phase) {
	return phase === "interim" ? "note" : "answer";
}

// Tool calls and results: delegate work (calls, results, waits) is a subagent; ask_user
// is a question box (ASK-VIEW; a no-answer error stays an error row); a failed result is
// an error row; everything else is plain work.
/** @param {{ tool?: string, isError?: boolean, delegate?: unknown }} [info] */
export function kindForTool({ tool, isError, delegate } = {}) {
	if (tool === "ask_user") return isError ? "error" : "question";
	if (delegate || tool === "delegate" || tool === "delegate_wait") return "subagent";
	return isError ? "error" : "work";
}

// Pill kinds (event-view.js): history folds/compactions are folds; every other system pill is an event.
export function pillKindFor(entryKind) {
	return entryKind === "bc.fold" || entryKind === "bc.unfold" || entryKind === "pi.compaction" ? "fold" : "event";
}
