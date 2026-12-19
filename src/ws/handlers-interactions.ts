// Arch F PR2-5: the interaction WS handlers (answer, delegate-cancel, push-decide,
// push-allow-set), moved verbatim from handleMessage in src/server.ts. The only renames
// are the session receivers (send->socket.send, active->socket.active,
// currentDocs()->socket.currentDocs(), reauthed/refusal closures ->
// socket.reauthed()/socket.refusal(), and the server-local helpers these bodies call
// effectiveFolderOf/setFolderPushAllow/pushAllowState/broadcastPushAllow/broadcastToChat
// ->socket.*) and the ctx receivers (config->ctx.config, harness->ctx.harness); imports
// from the owning modules keep their identical names. This module never imports
// src/server.ts.
import type { TaskId } from "@earendil-works/pi-durable";
import { AnswerSignal, checkAnswer, pendingQuestions } from "../agent/ask.js";
import { DelegateCancelledSignal, foregroundCancelKey, requestDelegateCancel, runningSubagents } from "../extensions/delegate/tool.js";
import { context } from "../agent/harness.js";
import { PushDecisionSignal, pendingPushes } from "../git/push-approval.js";
import { grantAfterDecision, isAllowed, loadAllowances, saveAllowances, withAllowance } from "../git/push-allowlist.js";
import { auditSecret } from "../secrets/secret-store.js";
import { sendResult } from "./errors.js";
import type { WsHandler } from "./session.js";

// Auditing is observability, not the operation (mirrors auditSecretBestEffort in
// handlers-secrets.ts): the audit gets its own catch that only logs, so a failed audit
// append after a save/delivery can never flip the one stamped reply.
function auditPushBestEffort(dataDir: string, entry: Parameters<typeof auditSecret>[1]): void {
	try {
		auditSecret(dataDir, entry);
	} catch (error) {
		console.error("push audit failed:", error);
	}
}

export const handleAnswer: WsHandler<"question.answer"> = async (ctx, socket, msg) => {
	// Only a question that is open in the chat on this socket can be answered. The answer goes to the parked tool call.
	const open = pendingQuestions(socket.currentDocs());
	const question = open.find((q) => q.taskId === msg.taskId && q.key === msg.key);
	if (!question) return sendResult(socket, false, { kind: "answer", taskId: msg.taskId, key: msg.key, error: "That question is no longer open." });
	const checked = checkAnswer(msg.text);
	if (!checked.ok) return sendResult(socket, false, { kind: "answer", taskId: msg.taskId, key: msg.key, error: checked.error });
	const result = await ctx.harness.signal(msg.taskId as unknown as TaskId, AnswerSignal, msg.key, { text: checked.text }, context);
	if (result === "delivered") sendResult(socket, true, { kind: "answer", taskId: msg.taskId, key: msg.key });
	else sendResult(socket, false, { kind: "answer", taskId: msg.taskId, key: msg.key, error: "The question was already answered or has closed." });
};

export const handleDelegateCancel: WsHandler<"delegate.cancel"> = async (ctx, socket, msg) => {
	// Cancel a running subagent shown in the open chat: a foreground parked delegate is
	// signalled on its tool task; otherwise fall back to the background anchor by child id.
	if (!Number.isInteger(msg.conversationId) || msg.conversationId <= 0) return sendResult(socket, false, { kind: "delegate-cancel", conversationId: msg.conversationId });
	const row = runningSubagents(socket.currentDocs()).find((s) => Number(s.conversationId) === msg.conversationId);
	if (row) {
		const result = await ctx.harness.signal(row.taskId as unknown as TaskId, DelegateCancelledSignal, foregroundCancelKey(row.taskId), { runId: foregroundCancelKey(row.taskId) }, context);
		return sendResult(socket, result === "delivered" || result === "duplicate", { kind: "delegate-cancel", conversationId: msg.conversationId });
	}
	const outcome = await requestDelegateCancel({ conversationId: socket.active.id, commit: (change, ctx) => socket.active.commit(change, ctx) }, context, { conversationId: msg.conversationId });
	sendResult(socket, outcome.outcome === "cancelling", { kind: "delegate-cancel", conversationId: msg.conversationId });
};

export const handlePushDecide: WsHandler<"push.decide"> = async (ctx, socket, msg) => {
	// Only a push that is waiting for approval in this chat can be decided. The app pushes; the runner never does.
	const open = pendingPushes(socket.currentDocs());
	const push = open.find((p) => p.taskId === msg.taskId && p.key === msg.key);
	if (!push) return sendResult(socket, false, { kind: "push", taskId: msg.taskId, key: msg.key, error: "That push is no longer waiting for approval." });
	// Allow always turns on this folder's setting (every chat in the folder inherits it). It is saved only with an approval, needs the app token window,
	// and is audited. A rejection never turns it on.
	// Allow always never covers main: pushes to main always get a card.
	const approve = msg.approve === true;
	const requested = msg.allowAlways === true;
	// Refusal check: would this decision grant (if delivered) and is the app token window open?
	if (grantAfterDecision(push, approve, requested, true) && !socket.reauthed()) {
		auditPushBestEffort(ctx.config.dataDir, { action: "grant", name: "push", outcome: "refused", detail: "allow always: not re-authenticated" });
		return sendResult(socket, false, { kind: "push", taskId: msg.taskId, key: msg.key, error: "Enter the app token again to allow pushes always." });
	}
	const result = await ctx.harness.signal(msg.taskId as unknown as TaskId, PushDecisionSignal, msg.key, { approve }, context);
	// The grant is saved only after the decision is delivered, so a stale card cannot turn it on.
	const allowAlways = grantAfterDecision(push, approve, requested, result === "delivered");
	if (allowAlways) {
		const folder = socket.effectiveFolderOf(socket.active.id);
		socket.setFolderPushAllow(folder, true);
		auditPushBestEffort(ctx.config.dataDir, { action: "grant", name: "push", outcome: "ok", detail: `allow always on for folder ${folder} (chat ${socket.active.id}), branch ${push.branch}` });
		socket.broadcastPushAllow(folder, true);
	}
	if (result === "delivered") sendResult(socket, true, { kind: "push", taskId: msg.taskId, key: msg.key });
	else sendResult(socket, false, { kind: "push", taskId: msg.taskId, key: msg.key, error: "The push was already decided or has closed." });
};

export const handlePushAllowSet: WsHandler<"push.allow-set"> = async (ctx, socket, msg) => {
	// The folder's Allow always setting for the open chat's folder (every chat in the folder inherits it),
	// changed from the chat. Needs the app token window, like secret changes.
	const on = msg.on === true;
	const folder = socket.effectiveFolderOf(socket.active.id);
	if (!socket.reauthed()) {
		auditPushBestEffort(ctx.config.dataDir, { action: on ? "grant" : "revoke", name: "push", outcome: "refused", detail: `allow always: not re-authenticated (folder ${folder})` });
		// Resend the real state so the checkbox goes back to what is saved.
		socket.broadcastToChat(String(socket.active.id), { type: "push-allow", conversationId: String(socket.active.id), on: socket.pushAllowState(socket.active.id) });
		return socket.send(socket.refusal("change push permissions"));
	}
	socket.setFolderPushAllow(folder, on);
	// A legacy per-chat entry for this chat (not yet migrated) would keep it on; drop it so off really is off.
	if (!on && isAllowed(loadAllowances(ctx.config.dataDir), String(socket.active.id))) saveAllowances(ctx.config.dataDir, withAllowance(loadAllowances(ctx.config.dataDir), String(socket.active.id), false));
	auditPushBestEffort(ctx.config.dataDir, { action: on ? "grant" : "revoke", name: "push", outcome: "ok", detail: `allow always ${on ? "on" : "off"} for folder ${folder} (chat ${socket.active.id})` });
	socket.broadcastPushAllow(folder, on);
	// The broadcast above is unstamped (other tabs learn the state from it), so the
	// originator still needs its own stamped reply — without one a wsRequester caller
	// would wait out the 30s timeout despite the setting being saved (mirrors
	// handlePushDecide's kind:"push" success reply above).
	sendResult(socket, true, { kind: "push" });
};
