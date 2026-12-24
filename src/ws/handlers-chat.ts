// Arch F PR2-2: the 10 chat-core WS handlers (submit, queued-*, abort, fork, new, open, delete,
// list), moved verbatim from handleMessage in src/server.ts. The only renames are the session
// receivers (send->socket.send, active->socket.active, openChat->socket.openChat,
// currentDocs->socket.currentDocs, applyChat->socket.applyChat, chatList->socket.chatList,
// stampActivity->socket.stampActivity, folderOf->socket.folderOf, plus the extra session
// helpers makeFolder/ensureAgentsFile/refreshFolder/removeSchedulesFor) and the ctx receivers
// for the server locals that alias AppContext fields (titles, harness, explicitStops, ... ->
// ctx.<field>); imports from the owning modules keep their identical names. This module never
// imports src/server.ts.
import type { ConversationId, EntryId, SubmissionId } from "@earendil-works/pi-durable";
import { pruneChatMapsFor } from "../bootstrap.js";
import { saveTitles, titleFrom } from "../chats/chats.js";
import { checkFolderName, defaultFolderFor, saveChatFolders } from "../folders/chat-folder.js";
import { saveChatInstructions } from "../chats/chat-instructions.js";
import { context } from "../agent/harness.js";
import { nextVisibleChat, saveHiddenChats } from "../chats/hidden-chats.js";
import { queuedMessages, queuedSteerNowText } from "../agent/steer.js";
import { hasParkedReporter } from "../extensions/delegate/tool.js";
import { stripVoiceMarker, withVoiceMarker } from "../voice/spoken-rule.js";
import { saveWorkspaceConfigs } from "../folders/workspace-config.js";
import { sendResult } from "./errors.js";
import type { WsHandler, WsSession } from "./session.js";
import type { AppContext } from "../app-context.js";

export const handleSubmit: WsHandler<"chat.submit"> = async (ctx, socket, msg) => {
	// steer: joins the running answer after the current tool step. followUp (default): waits for the answer to finish.
	const whenBusy = msg.whenBusy === "steer" ? "steer" : "followUp";
	// A spoken submit (V0-3) saves the [Voice] marker line on the user entry; typed submits save the text as-is.
	const content = msg.spoken === true ? withVoiceMarker(msg.content) : msg.content;
	// The folder's AGENTS.md is read again first, so an edit reaches this answer. A read error keeps the last rules
	// and stops the submit: reporting failure and then submitting anyway would show an error toast for a delivered
	// message (and a retry would duplicate it). The message is not sent, so the retry is clean.
	const folder = socket.folderOf(socket.active.id);
	if (folder) {
		const refreshed = await ctx.folderRules.refresh(folder);
		if (refreshed.error) return sendResult(socket, false, { error: refreshed.error });
		if (refreshed.changed) await socket.applyChat(socket.active, socket.active.id);
	}
	// WA-FIX gap 3: a steer submit carries entry data so the transcript can tag it "steered mid-run";
	// follow-ups stay plain pi.user entries with no data.
	const entry = whenBusy === "steer" ? { kind: "pi.user", data: { whenBusy: "steer" } } : undefined;
	ctx.watchTurnLimit(socket.active, await socket.active.submit({ type: "input", content, whenBusy, ...(entry ? { entry } : {}) }, context));
	ctx.explicitStops.clear(socket.active.id);
	socket.stampActivity(socket.active.id);
	const key = String(socket.active.id);
	if (!ctx.titles[key] || ctx.titles[key] === "Chat") {
		// Strip before titleFrom so a chat title never shows the [Voice] marker.
		ctx.titles[key] = titleFrom(stripVoiceMarker(content));
		saveTitles(ctx.config.dataDir, ctx.titles, ctx.backend);
	}
	socket.send(await socket.chatList());
};

export interface SpokenSubmitterLocals {
	folderOf: WsSession["folderOf"];
	applyChat: WsSession["applyChat"];
	stampActivity: WsSession["stampActivity"];
	chatList: WsSession["chatList"];
	conversation: (chatId: unknown) => Promise<WsSession["active"] | undefined>;
}

/**
 * Builds the voice session's submitSpoken dep (Card T1): resolves the chat's
 * Conversation and replays the real chat.submit handler verbatim with
 * spoken+steer, so a spoken close lands exactly like a typed steer submit.
 * Unknown/null chats are silent no-ops (the turn still closes on the voice
 * socket). Exported so tests pin the verbatim payload.
 */
export function makeSpokenSubmitter(
	ctx: AppContext,
	locals: SpokenSubmitterLocals,
): (chatId: unknown, text: string) => Promise<void> {
	return async (chatId, text) => {
		if (chatId === null || chatId === undefined) return;
		const conv = await locals.conversation(chatId).catch(() => undefined);
		if (conv === undefined) return;
		const session = {
			active: conv,
			folderOf: locals.folderOf,
			applyChat: locals.applyChat,
			stampActivity: locals.stampActivity,
			chatList: locals.chatList,
			send: () => {},
		} as unknown as WsSession;
		await handleSubmit(ctx, session, { type: "chat.submit", content: text, spoken: true, whenBusy: "steer" });
	};
}

export const handleQueuedDelete: WsHandler<"chat.queued-delete"> = async (ctx, socket, msg) => {
	// Withdraw one queued steer/follow-up so it never joins the run. Only an id still queued in the
	// chat open on this socket can be deleted (the answer/push pattern), and the withdrawal is scoped
	// to that chat, so a stale or foreign id can never withdraw another chat's message. An id that
	// landed between the card rendering and the click is a quiet no-op: the next view shows the
	// message in the transcript instead. Removal is server-side only; the watch view drops the card.
	if (typeof msg.id !== "number" || !Number.isInteger(msg.id) || msg.id <= 0) return sendResult(socket, false, { error: "That queued message cannot be deleted." });
	const open = queuedMessages(socket.currentDocs());
	if (!open.some((q) => q.id === msg.id)) return;
	await ctx.harness.abortSubmission(msg.id as unknown as SubmissionId, context, socket.active.id);
};

export const handleQueuedSteerNow: WsHandler<"chat.queued-steer-now"> = async (ctx, socket, msg) => {
	// Steer one queued message now (Card 3C, D1: no native promote, so withdraw + resubmit). Only an id
	// still queued in the chat open on this socket can be steered now, and the withdrawal is scoped to
	// that chat, so a stale or foreign id can never touch another chat's message. An id that already
	// landed between the card rendering and the click is a quiet no-op, exactly like queued-delete.
	// The resubmitted payload is the full server-side queued text looked up by id below — never the
	// client card preview, which is truncated to 280 chars and would lose the tail of the message.
	// Abort-first ordering: the original submission is withdrawn first and the text is resubmitted
	// only when that withdrawal reports "aborted"; "settled"/"not_found" means it already landed (or
	// never existed here), and resubmitting then would deliver it twice. If the resubmit itself
	// throws after a successful abort, the full server-side text is sent back in the error's
	// restoreText so the browser restores it in the composer (Card 2D, bug 12) rather than
	// losing it. Unlike the submit handler above, there is deliberately
	// no folder-rules refresh or title side effect here: the payload is an existing queued user
	// message already admitted to this chat, not new user text typed at the composer.
	if (typeof msg.id !== "number" || !Number.isInteger(msg.id) || msg.id <= 0) return sendResult(socket, false, { error: "That queued message cannot be steered now." });
	const text = queuedSteerNowText(queuedMessages(socket.currentDocs()), msg.id);
	if (text === null) return;
	const result = await ctx.harness.abortSubmission(msg.id as unknown as SubmissionId, context, socket.active.id);
	if (result !== "aborted") return;
	try {
		ctx.watchTurnLimit(socket.active, await socket.active.submit({ type: "input", content: text, whenBusy: "steer", entry: { kind: "pi.user", data: { whenBusy: "steer" } } }, context));
		ctx.explicitStops.clear(socket.active.id);
	} catch {
		return sendResult(socket, false, { error: "Steer now could not be sent — your message has been restored in the composer below.", restoreText: text });
	}
};

export const handleQueuedDeliverNow: WsHandler<"chat.queued-deliver-now"> = async (ctx, socket, msg) => {
	// Deliver a delegate report held behind an explicit Stop (bug E). Chat-scoped like
	// queued-delete: only the chat open on this socket, and only a still-held delegate
	// report re-checked server-side — a stale click (already cleared/delivered, or nothing
	// held) is a quiet no-op. The marker is cleared BEFORE the submit; a busy-reject race
	// is harmless (the next user submit clears anyway, and repeat clicks fail the re-check).
	// Whole-inbox delivery via a continue, exactly like the stranded drain.
	if (!ctx.explicitStops.isStopped(socket.active.id)) return;
	const queuedReport = queuedMessages(socket.currentDocs()).some((q) => q.delegateReport);
	// Idle-arrival follow-up: with no run running the reporter never queued an inbox item —
	// it is parked (sleeping) in its report phase. Deliver-now then only clears the marker;
	// the reporter's ≤1s poll re-checks, admits the report as a steer, and that admission
	// itself starts the run on the idle chat. No continue submit (nothing is queued).
	const parked = queuedReport ? false : await hasParkedReporter({ conversationId: socket.active.id, commit: (change, ctx2) => socket.active.commit(change, ctx2) }, context);
	if (!queuedReport && !parked) return;
	ctx.explicitStops.clear(socket.active.id);
	if (!queuedReport) return;
	try {
		ctx.watchTurnLimit(socket.active, await socket.active.submit({ type: "continue" }, context));
	} catch {
		// Busy-reject race: a run already started; it will place the held items itself.
	}
};

export const handleAbort: WsHandler<"chat.abort"> = async (ctx, socket, msg) => {
	ctx.explicitStops.set(socket.active.id);
	await socket.active.abort(context);
};

export const handleFork: WsHandler<"chat.fork"> = async (ctx, socket, msg) => {
	// Branch: a new chat with the history up to and including entryId, then switch to it.
	const fork = await socket.active.fork(msg.entryId as unknown as EntryId, { ownership: { kind: "ownerless" } }, context);
	ctx.conversationIndex.add({ id: fork.id, parentId: socket.active.id, taskOwned: false });
	socket.stampActivity(fork.id);
	ctx.titles[String(fork.id)] = `Branch of ${ctx.titles[String(socket.active.id)] ?? "Main chat"}`.slice(0, 80);
	saveTitles(ctx.config.dataDir, ctx.titles, ctx.backend);
	if (ctx.chatInstructions[String(socket.active.id)] !== undefined) {
		ctx.chatInstructions[String(fork.id)] = ctx.chatInstructions[String(socket.active.id)];
		saveChatInstructions(ctx.config.dataDir, ctx.chatInstructions, ctx.backend);
	}
	const parentChatModel = ctx.chatModels.get(socket.active.id);
	if (parentChatModel) ctx.chatModels.update(fork.id, parentChatModel);
	// The remaining per-chat configuration (reviews/thinking/keep-going/billion-context/
	// delegates) rides along the same way: raw rows, before applyChat
	// reads the fork's own values. See ChatStateStore.copyForkSettings.
	ctx.chatState.copyForkSettings(socket.active.id, fork.id);
	// The fork shares its parent chat's folder (a folderless parent's deterministic chat-<id>
	// folder included): no folder copy, the same files are already there.
	ctx.chatFolders[String(fork.id)] = socket.folderOf(socket.active.id);
	saveChatFolders(ctx.config.dataDir, ctx.chatFolders, ctx.backend);
	await socket.applyChat(fork, fork.id);
	await socket.openChat(fork);
	socket.send(await socket.chatList());
};

export const handleNew: WsHandler<"chat.new"> = async (ctx, socket, msg) => {
	// Optional folder under /workspace: created on the runner first, so a failure leaves no chat behind.
	const folder = typeof msg.folder === "string" ? msg.folder.trim() : "";
	if (folder) {
		const problem = checkFolderName(folder);
		if (problem) return sendResult(socket, false, { error: problem });
		if (!(await socket.makeFolder(folder))) return sendResult(socket, false, { error: "Could not create that folder on the runner." });
	}
	// A folder's AGENTS.md is read before the chat exists, so a refusal leaves no chat behind.
	// A folder with no AGENTS.md gets one that names the workspace location (an existing file is left alone).
	if (folder) {
		// Old workspace text (legacy) moves into AGENTS.md inside refresh, so the autofill only runs without it.
		if (ctx.folderRules.legacyText(folder) === undefined && !(await socket.ensureAgentsFile(folder))) return sendResult(socket, false, { error: "Could not create AGENTS.md in that folder on the runner." });
		const problem = await socket.refreshFolder(folder);
		if (problem) return sendResult(socket, false, { error: problem });
	}
	// A new folder starts with no MCP servers on. Existing folders keep their settings.
	if (folder && !Object.values(ctx.chatFolders).includes(folder) && !ctx.workspaceConfigs[folder]) {
		ctx.workspaceConfigs[folder] = { enabledMcp: [] };
		saveWorkspaceConfigs(ctx.config.dataDir, ctx.workspaceConfigs);
	}
	const conv = await ctx.harness.createConversation({ ownership: { kind: "ownerless" } }, context);
	ctx.conversationIndex.add({ id: conv.id, parentId: null, taskOwned: false });
	socket.stampActivity(conv.id);
	ctx.titles[String(conv.id)] = "Chat";
	saveTitles(ctx.config.dataDir, ctx.titles, ctx.backend);
	if (folder) {
		ctx.chatFolders[String(conv.id)] = folder;
		saveChatFolders(ctx.config.dataDir, ctx.chatFolders, ctx.backend);
	} else {
		// Blank folder: the chat gets its own deterministic chat-<id> folder (no workspace
		// config entry for it). Creation is best effort, as it was for folderless chats before: log and continue.
		const f = defaultFolderFor(conv.id);
		ctx.chatFolders[String(conv.id)] = f;
		saveChatFolders(ctx.config.dataDir, ctx.chatFolders, ctx.backend);
		if (!(await socket.makeFolder(f))) console.error(`runner: could not create folder ${f} for chat ${String(conv.id)}`);
		if (!(await socket.ensureAgentsFile(f))) console.error(`runner: could not create AGENTS.md in folder ${f} for chat ${String(conv.id)}`);
	}
	await socket.applyChat(conv, conv.id);
	await socket.openChat(conv);
	socket.send(await socket.chatList());
};

// Arch E2: the client hit a gap in the view-patch sequence (missed/skipped patch) and asks
// for a full resync of the chat open on its socket. The full rebuild + baseline reset live
// in the server connection closure (session.resyncView owns buildViewPayload and the watch
// entry), so this handler is only the route.
export const handleResync: WsHandler<"chat.resync"> = async (_ctx, socket) => {
	socket.resyncView();
};

// Load-earlier paging (PLAN LE1): the watch window only ever carries the newest
// ~50-100 entries, so the browser asks for the page just before the oldest entry
// it holds and the server reads that page from the chat open on this socket
// (never a client-named chat, so a forged conversationId cannot read another
// chat). Entry ids are integers with holes, so the exclusive cursor becomes the
// inclusive maxEntryId bound minus one, exactly as Pi Durable's own transcript
// loader turns exclusive bounds into inclusive EntryQuery bounds. The reply is
// ascending (oldest first, like a view) with hasMore from the scan continuation.
export const EARLIER_PAGE_SIZE = 50;

export const handleEarlier: WsHandler<"chat.earlier"> = async (_ctx, socket, msg) => {
	if (typeof msg.beforeEntryId !== "number" || !Number.isSafeInteger(msg.beforeEntryId) || msg.beforeEntryId <= 0) return sendResult(socket, false, { error: "That earlier page cannot be loaded." });
	const page = await socket.active.entries({ order: "descending", maxEntryId: (msg.beforeEntryId - 1) as unknown as EntryId }, EARLIER_PAGE_SIZE, undefined, context);
	socket.send({ type: "view-earlier", conversationId: socket.active.id, entries: [...page.items].reverse(), hasMore: page.next !== undefined });
};

export const handleOpen: WsHandler<"chat.open"> = async (ctx, socket, msg) => {
	const conv = await ctx.harness.conversation(msg.conversationId as unknown as ConversationId, context);
	if (!conv) return sendResult(socket, false, { error: "Chat not found." });
	await socket.openChat(conv);
	socket.send(await socket.chatList());
};

export const handleDelete: WsHandler<"chat.delete"> = async (ctx, socket, msg) => {
	// Hides a chat from the sidebar. History stays in storage. The socket moves to another visible chat,
	// or a new one is created when none is left.
	const id = String(msg.conversationId);
	if (!/^\d+$/.test(id)) return sendResult(socket, false, { error: "Chat not found." });
	if (id === String(ctx.root.id)) return sendResult(socket, false, { error: "The main chat cannot be deleted." });
	ctx.hiddenChats.add(id);
	saveHiddenChats(ctx.config.dataDir, ctx.hiddenChats, ctx.backend);
	// The deleted chat's schedules go with it (BUG-07); the tick must not submit into a hidden chat.
	socket.removeSchedulesFor(new Set([id]));
	pruneChatMapsFor(ctx, new Set([String(id)]));
	if (String(socket.active.id) === id) {
		// Index query with the old scan predicate preserved exactly: every indexed chat
		// (task-owned children included) except hidden ones, numeric ascending. The
		// just-deleted chat is already hidden and tombstoned out of the index above.
		const visible = ctx.conversationIndex.all().map((r) => String(r.id)).filter((x) => !ctx.hiddenChats.has(x));
		const next = nextVisibleChat(visible, id);
		const target = next === undefined ? undefined : await ctx.harness.conversation(next as unknown as ConversationId, context);
		if (target) {
			// The chosen fallback came from the index itself; re-add its own record
			// (idempotent) rather than guessed defaults, which could clobber its
			// fork parent or task-owned flag.
			const chosen = next === undefined ? undefined : ctx.conversationIndex.get(Number(next));
			if (chosen) ctx.conversationIndex.add(chosen);
			await socket.openChat(target);
		} else {
			const conv = await ctx.harness.createConversation({ ownership: { kind: "ownerless" } }, context);
			ctx.conversationIndex.add({ id: conv.id, parentId: null, taskOwned: false });
			ctx.titles[String(conv.id)] = "Chat";
			saveTitles(ctx.config.dataDir, ctx.titles, ctx.backend);
			await socket.applyChat(conv, conv.id);
			await socket.openChat(conv);
		}
	}
	socket.send(await socket.chatList());
};

export const handleList: WsHandler<"chat.list"> = async (ctx, socket, msg) => {
	socket.send(await socket.chatList());
};

export const handleRename: WsHandler<"chat.rename"> = async (ctx, socket, msg) => {
	const id = msg.conversationId;
	if (typeof id !== "number" || !Number.isSafeInteger(id) || id <= 0 || !ctx.conversationIndex.get(id)) return sendResult(socket, false, { error: "Chat not found." });
	const title = typeof msg.title === "string" ? msg.title.trim().slice(0, 80) : "";
	if (!title) return sendResult(socket, false, { error: "Title cannot be empty." });
	ctx.titles[String(id)] = title;
	saveTitles(ctx.config.dataDir, ctx.titles, ctx.backend);
	sendResult(socket, true);
	socket.send(await socket.chatList());
};
