// Queued steer/follow-up visibility (SQ): a message sent while a run is busy sits in the conversation's
// pi.inbox doc until the next boundary places it as a transcript entry. The browser could not see it, so a
// steer appeared to vanish until the agent acted. queuedMessages() extracts the queued user inputs from the
// watch docs so the server can send them with every `view` (server-derived, like pendingQuestions in ask.ts);
// the browser renders them as queued cards that disappear in the same view that gains the transcript entry
// (placement and inbox removal are one commit in pi-durable, so there is no duplicate and no gap).
//
// pi.inbox shape (pi-durable harness InboxState/InboxItem): { items: [{ id, mode: "steer"|"followUp"|"write",
// content, ... }] } where user content is a string or an array of text/image parts, and "write" items are
// display-only entry writes with no content. Anything odd is skipped, never thrown on. The numeric id is the
// submission id: the browser sends it back with `queued-delete` and the server withdraws exactly that
// submission (harness.abortSubmission), so a queued message can be deleted before it joins the run.

export interface QueuedMessage {
	text: string;
	kind: "steer" | "followUp";
	id?: number;
	/** A background delegate's reporter post (see below): labelled distinctly in the browser, no Delete. */
	delegateReport?: boolean;
	/**
	 * Held behind an explicit Stop (bug E): present (true) only on a delegate report viewed while its
	 * chat is explicitly stopped, so the browser can offer "Deliver now" instead of auto-draining it.
	 * Absent otherwise — in particular when not held, so the unheld shape is unchanged.
	 */
	held?: boolean;
}

/**
 * The prefix every background-delegate report starts with (`delegateReportText` in
 * src/delegate/tool.ts: "[Background subagent <role> finished] …" / "[… <status>] …"). A queued
 * report is not the user's message: while the parent run is busy the agent has not received it yet —
 * it waits in pi.inbox until the current tool step finishes (the reporter steers, onAbort "keep"),
 * or, if the parent is idle, it places at once and starts a new run. Tagging it lets the browser say so instead of showing a generic queued card, and its
 * submission id is withheld so the card offers no Delete (deleting would withdraw the subagent's
 * answer before the agent ever sees it; the full answer remains in the child chat). Accepted
 * edge: a user message starting with this exact prefix is tagged the same way — the cost is only
 * the missing Delete button.
 */
export const DELEGATE_REPORT_PREFIX = "[Background subagent ";

function textFromContent(content: unknown): string | undefined {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return undefined;
	let text = "";
	for (const part of content) {
		const p = part as { type?: unknown; text?: unknown } | undefined;
		if (p && typeof p === "object" && p.type === "text" && typeof p.text === "string") text += p.text;
	}
	return text;
}

export function queuedMessages(docs: Record<string, unknown> | undefined, held = false): QueuedMessage[] {
	const items = (docs?.["pi.inbox"] as { items?: unknown } | undefined)?.items;
	if (!Array.isArray(items)) return [];
	const out: QueuedMessage[] = [];
	for (const raw of items) {
		if (!raw || typeof raw !== "object") continue;
		const item = raw as { id?: unknown; mode?: unknown; content?: unknown };
		if (item.mode !== "steer" && item.mode !== "followUp") continue;
		const text = textFromContent(item.content);
		if (text === undefined || text === "") continue;
		const queued: QueuedMessage = { text, kind: item.mode };
		if (text.startsWith(DELEGATE_REPORT_PREFIX)) {
			queued.delegateReport = true;
			if (held) queued.held = true;
		}
		else if (typeof item.id === "number") queued.id = item.id;
		out.push(queued);
	}
	return out;
}

/**
 * The full server-side text of the queued message with this submission id, or null when no queued
 * item carries it. Used only by the server's `queued-steer-now` handler (Card 3C): the text resubmitted
 * as a steer must be this full text — the client card preview is truncated to 280 chars and must never be
 * resubmitted. Delegate reports carry no id (see above), so they are unreachable here by construction.
 * Tolerates a non-array or odd entries without throwing.
 */
export function queuedSteerNowText(queued: QueuedMessage[], id: number): string | null {
	if (!Array.isArray(queued)) return null;
	const found = queued.find((q) => q?.id === id);
	return found && typeof found.text === "string" ? found.text : null;
}

/**
 * True when a deliverable input is stranded in pi.inbox with no live run: deliverable inputs only
 * place at a boundary, and a run that failed (model error, turn limit) after the input queued
 * never reaches one — under pi-durable's default `afterFailedRun: "keep"` the failed run leaves
 * queued steer/follow-up inputs in the inbox, so nothing places them until the next input or
 * continue. That strands ordinary user messages exactly like background-delegate reports
 * (owner report 2026-12-11: queued messages stay queued forever). No live run is `pi.live.run`
 * absent; a run in its after-run tasks still counts as busy (`run.afterRun`), so this stays
 * false then. The server checks this on every view of the open chat and submits a continue,
 * which places queued items first and starts a run on them — so the agent receives them.
 * Reports admitted before the reporter steered (follow-ups) strand the same way and drain the
 * same way.
 */
export function hasStrandedQueuedMessage(docs: Record<string, unknown> | undefined, explicitlyStopped = false): boolean {
	// Bug E: after an explicit Stop the kept queue is held on purpose, not stranded — the drain must
	// not restart a run the user just stopped. A failed run (no marker) still drains as before.
	if (explicitlyStopped) return false;
	const live = docs?.["pi.live"] as { run?: unknown } | undefined;
	if (!live || typeof live !== "object" || live.run !== undefined) return false;
	return queuedMessages(docs).length > 0;
}
