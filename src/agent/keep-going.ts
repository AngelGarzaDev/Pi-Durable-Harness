// Keep-going loop, pure decisions (no I/O). Per chat, on by default for 1 extra round (user 2026-12-09); a chat
// that was explicitly switched off stays off. When a run ends with an answer, the chat's
// model is asked to finish the work. The model ends its final answer with a line that is exactly DONE when the task
// is complete. If the answer does not end that way, the run continues with KEEP_GOING_TEXT, up to a cap of
// continues per user request. Continuations are marked with KEEP_GOING_MARK so they can be counted and skipped.

export const KEEP_GOING_MARK = "[Keep going]";
// A run that stopped at Max tool rounds and was resumed after a progress check (src/agent/turn-limit.ts).
// These count against the same per-request budget as keep-going continuations (see countContinues).
export const TURN_LIMIT_MARK = "[Turn limit]";
// Transcript entry kind for the stop note (written by the keep-going stop task, and by the review task when
// review and keep-going are both on and the review passes; see review.ts).
export const KEEP_GOING_STOP_KIND = "keep-going-stop";
// The extension name (src/agent/keep-going-hook.ts). Delegate children have it removed from their
// copied selection (src/delegate/tool.ts): the DONE loop is a top-level chat's final-answer
// protocol, and a child id has no settings entry, so the default-on hook would continue the
// child after its report and replace the report with a closing-only/bare-DONE final message.
export const KEEP_GOING_EXTENSION = "keep-going";
export const DONE_MARKER = "DONE";
export const DEFAULT_MAX_CONTINUES = 1;
export const HARD_MAX_CONTINUES = 20;

// Added to the system prompt of a chat with keep-going on. The model is told the marker before it first answers.
export const KEEP_GOING_PROMPT = [
	"When the user asks for a task that takes several steps, keep working until it is done.",
	`When the task is complete, end your final message with a last line containing only ${DONE_MARKER}.`,
	`Write ${DONE_MARKER} exactly like that: uppercase, alone on the last line, with nothing after it (no summary, no sign-off).`,
	`If you are only reporting progress or a summary but more steps remain, do not write ${DONE_MARKER}.`,
	`If you are blocked or need the user to decide something, do not write ${DONE_MARKER}; explain what you need instead.`,
	"If your answer ends by asking the user a question or asking them to decide or provide something, the loop stops and waits for them — do not add DONE and do not keep working.",
].join("\n");

// Sent as the next message when the answer did not end with DONE. It does not assert the task is unfinished
// (a finished task must not be prodded into inventing more work): the model either confirms completion with
// DONE or carries on.
export const KEEP_GOING_TEXT = `${KEEP_GOING_MARK} If the task is complete, end your final message with a last line containing only ${DONE_MARKER}. If it is not complete yet, continue the work.`;

export function clampMaxContinues(value: unknown): number {
	if (typeof value !== "number" || !Number.isFinite(value)) return DEFAULT_MAX_CONTINUES;
	return Math.min(HARD_MAX_CONTINUES, Math.max(1, Math.floor(value)));
}

export function endsWithDone(answer: string): boolean {
	const lines = answer.split("\n").map((l) => l.trim()).filter(Boolean);
	const last = lines.at(-1);
	if (!last) return false;
	// Lenient about how the marker is dressed up: markdown emphasis, a trailing full stop, and case.
	// Extra words still disqualify it ("I am DONE with this." is not a finish signal).
	const bare = last.replace(/^[*_`#]+/, "").replace(/[*_`#]+$/, "").replace(/[.!]+$/, "").trim();
	return bare.toUpperCase() === DONE_MARKER;
}

export type KeepGoingDecision = { continue: string } | { stop: "done" | "cap" | "empty" | "awaiting" };

// continuesSoFar: how many continuations this user request already has (see countContinues).
const AWAITING_PHRASE = /\b(i need you to|i need your|need your (?:input|decision|answer|approval|reply)|waiting for your|awaiting your|please (?:tell|confirm|choose|provide|let me know)|let me know (?:what|which|if|when)|what should i|which (?:one|option|way|approach)|do you want|would you like|should i)\b/i;

// True when the answer's last non-empty line addresses the user and waits for a reply: it ends in a
// question, or asks the user to decide/provide something. Such answers are compliant blocked turns
// (KEEP_GOING_PROMPT forbids DONE there), so the loop must stop instead of prodding [Keep going].
export function asksUser(answer: string): boolean {
	const lines = answer.split("\n").map((l) => l.trim()).filter(Boolean);
	const last = lines.at(-1) ?? "";
	if (!last) return false;
	// Mirror endsWithDone: tolerate markdown/quote dressing on the trailing question.
	const undressed = last.replace(/[*_`#"'”’)\]]+$/, "").trim();
	return undressed.endsWith("?") || AWAITING_PHRASE.test(last);
}

export function decideKeepGoing(input: { answer: string; continuesSoFar: number; maxContinues: number }): KeepGoingDecision {
	if (endsWithDone(input.answer)) return { stop: "done" };
	if (input.answer.trim() === "") return { stop: "empty" };
	if (asksUser(input.answer)) return { stop: "awaiting" };
	if (input.continuesSoFar >= clampMaxContinues(input.maxContinues)) return { stop: "cap" };
	return { continue: KEEP_GOING_TEXT };
}

// True for any continuation message (keep-going, or a turn-limit resume), i.e. not a real user request.
export function isContinuationText(text: string): boolean {
	return text.startsWith(KEEP_GOING_MARK) || text.startsWith(TURN_LIMIT_MARK);
}

// Given the user messages of a chat, newest first, count the continuations that follow the latest real request.
// Turn-limit resumes count too: both kinds of continuation spend the same per-request budget.
export function countContinues(userTextsNewestFirst: string[]): number {
	let count = 0;
	for (const text of userTextsNewestFirst) {
		if (!isContinuationText(text)) break;
		count++;
	}
	return count;
}

export function stopLabel(stop: "done" | "cap" | "empty" | "awaiting"): string {
	if (stop === "done") return "The task is done.";
	if (stop === "awaiting") return "Stopped: waiting for your reply.";
	if (stop === "cap") return "Stopped: the keep-going limit was reached. Send a message to continue.";
	return "Stopped: the last answer was empty.";
}
