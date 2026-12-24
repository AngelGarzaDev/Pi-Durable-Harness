// Arch F PR2-2: the routed chat-core handlers in src/ws/handlers-chat.ts exercised with fake
// ctx/session objects (no server boot). Fakes cast `as unknown as AppContext` /
// `as unknown as WsSession`, per the tests/bootstrap.test.ts:74 fake-ctx precedent; only the
// fields each handler body actually touches are stubbed, and the stubs record call order/args.
// Arch F PR2-3 adds two fake tests for the moved schedules/settings handlers (thinking,
// schedule-add), same style.
// Arch F PR2-4 adds two fake tests for the moved folder handlers (folder-pin, folder-order).
// Arch F PR2-5 adds three fake tests for the moved interactions/system handlers
// (push-decide, build-status).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AppContext } from "../src/app-context.ts";
import { EARLIER_PAGE_SIZE, handleAbort, handleEarlier, handleQueuedSteerNow } from "../src/ws/handlers-chat.ts";
import { handleScheduleAdd, handleScheduleDelete, handleScheduleToggle } from "../src/ws/handlers-schedules.ts";
import { handleBillionContext, handleThinking } from "../src/ws/handlers-settings.ts";
import { handleChatOrder, handleFolderDelete, handleFolderOrder, handleFolderPin, handleFolderRename } from "../src/ws/handlers-folders.ts";
import { handleAnswer, handleDelegateCancel, handlePushDecide } from "../src/ws/handlers-interactions.ts";
import { handleBuildStatus } from "../src/ws/handlers-system.ts";
import { handleMcpReconnect } from "../src/ws/handlers-secrets.ts";
import { loadChatOrder } from "../src/folders/chat-order.ts";
import { ConversationIndex } from "../src/chats/conversation-index.ts";
import { dispatchWsMessage } from "../src/ws/router.ts";
import type { WsSession } from "../src/ws/session.ts";
import type { ServerMessage } from "../shared/protocol.ts";

test("ws-router abort: the explicit-stop marker is set BEFORE active.abort() runs", async () => {
	const order: string[] = [];
	const ctx = {
		explicitStops: {
			set: (id: string | number) => order.push(`set:${id}`),
			clear: (id: string | number) => order.push(`clear:${id}`),
			isStopped: () => false,
		},
	} as unknown as AppContext;
	const socket = {
		active: {
			id: 7,
			abort: async () => {
				order.push("abort");
			},
		},
		send: () => order.push("send"),
	} as unknown as WsSession;
	await handleAbort(ctx, socket, { type: "chat.abort" });
	assert.deepEqual(order, ["set:7", "abort"], "marker set first, then the abort call");
});

test("ws-router queued-steer-now: a settled/aborted-elsewhere withdrawal does not resubmit", async () => {
	const sent: ServerMessage[] = [];
	let submitCalls = 0;
	const abortArgs: unknown[][] = [];
	const ctx = {
		harness: {
			abortSubmission: async (...args: unknown[]) => {
				abortArgs.push(args);
				return "settled";
			},
		},
		explicitStops: { clear: () => assert.fail("settled withdrawal must not clear the marker") },
		watchTurnLimit: () => assert.fail("settled withdrawal must not reach watchTurnLimit"),
	} as unknown as AppContext;
	const socket = {
		active: {
			id: 7,
			submit: async () => {
				submitCalls++;
			},
		},
		currentDocs: () => ({ "pi.inbox": { items: [{ id: 5, mode: "steer", content: "full" }] } }),
		send: (payload: ServerMessage) => sent.push(payload),
	} as unknown as WsSession;
	await handleQueuedSteerNow(ctx, socket, { type: "chat.queued-steer-now", id: 5 });
	assert.equal(abortArgs.length, 1, "the withdrawal was attempted exactly once");
	assert.equal(abortArgs[0][0], 5, "scoped to the queued submission id from msg");
	assert.equal(abortArgs[0][2], 7, "scoped to the chat open on this socket");
	assert.equal(submitCalls, 0, "settled means it already landed: no resubmit (no double delivery)");
	assert.deepEqual(sent, [], "a settled withdrawal is a quiet no-op: nothing sent");
});

test("ws-router queued-steer-now: a throwing resubmit sends restoreText with the full server-side text", async () => {
	const sent: ServerMessage[] = [];
	const ctx = {
		harness: {
			abortSubmission: async () => "aborted",
		},
		explicitStops: { clear: () => assert.fail("a failed resubmit must not clear the marker") },
		watchTurnLimit: () => assert.fail("watchTurnLimit is not reached when submit throws"),
	} as unknown as AppContext;
	const socket = {
		active: {
			id: 7,
			submit: async () => {
				throw new Error("busy");
			},
		},
		currentDocs: () => ({ "pi.inbox": { items: [{ id: 5, mode: "steer", content: "full" }] } }),
		send: (payload: ServerMessage) => sent.push(payload),
	} as unknown as WsSession;
	await handleQueuedSteerNow(ctx, socket, { type: "chat.queued-steer-now", id: 5 });
	assert.deepEqual(sent, [
		{
			type: "result",
			ok: false,
			error: "Steer now could not be sent — your message has been restored in the composer below.",
			restoreText: "full",
		},
	], "the catch sends the full server-side text back as restoreText for the composer");
});

test("ws-router thinking: an invalid level is refused with an error and no store mutation", async () => {
	const sent: ServerMessage[] = [];
	let updateCalls = 0;
	let applyCalls = 0;
	const ctx = {
		thinking: {
			update: () => {
				updateCalls++;
				return null;
			},
		},
	} as unknown as AppContext;
	const socket = {
		active: { id: 7 },
		applyChat: async () => {
			applyCalls++;
		},
		send: (payload: ServerMessage) => sent.push(payload),
	} as unknown as WsSession;
	await handleThinking(ctx, socket, { type: "settings.thinking", level: "bogus" });
	assert.deepEqual(sent, [{ type: "result", ok: false, error: "Unknown thinking level." }], "invalid level sends the error reply");
	assert.equal(updateCalls, 0, "the thinking store is not mutated for an invalid level");
	assert.equal(applyCalls, 0, "applyChat is not reached for an invalid level");
});

test("ws-router billion-context BCUI-1: a protection-only frame merges, applies, and replies with on + config", async () => {
	const sent: ServerMessage[] = [];
	const patches: unknown[] = [];
	let updateCalls = 0;
	let stored: Record<string, unknown> = { on: true };
	const ctx = {
		billionContext: {
			update: () => {
				updateCalls++;
			},
			updateProtection: (_id: number, patch: Record<string, unknown>) => {
				patches.push(patch);
				stored = { ...stored, ...patch };
				return stored;
			},
			configFor: () => ({ ...stored }),
		},
	} as unknown as AppContext;
	const socket = {
		active: { id: 7 },
		applyChat: async () => {},
		send: (payload: ServerMessage) => sent.push(payload),
	} as unknown as WsSession;
	await handleBillionContext(ctx, socket, { type: "settings.billion-context", protectedTools: ["bash"], compressKeepRecent: 5, turnAligned: true });
	assert.deepEqual(patches, [{ protectedTools: ["bash"], compressKeepRecent: 5, turnAligned: true }], "the protection patch is merged, not the switch");
	assert.equal(updateCalls, 0, "a protection-only frame does not touch `on`");
	assert.deepEqual(sent, [{ type: "billioncontext", conversationId: 7, on: true, config: { on: true, protectedTools: ["bash"], compressKeepRecent: 5, turnAligned: true } }], "the reply keeps on and adds the full config");
});

test("ws-router schedule-add: empty content is refused with an error and ctx.schedules is unchanged", async () => {
	const sent: ServerMessage[] = [];
	let broadcastCalls = 0;
	const existing = { id: "s1", title: "Existing", chatId: "7", content: "keep me", timing: { kind: "every", everySeconds: 3600 }, paused: false, createdAt: 1, nextRunAt: 2 };
	const ctx = {
		schedules: [existing],
		config: { dataDir: "/nonexistent" },
		harness: { conversation: async () => assert.fail("empty content must not look up a chat") },
	} as unknown as AppContext;
	const socket = {
		active: { id: 7 },
		broadcastSchedules: () => {
			broadcastCalls++;
		},
		send: (payload: ServerMessage) => sent.push(payload),
	} as unknown as WsSession;
	await handleScheduleAdd(ctx, socket, { type: "schedule.add", content: "   ", timing: { kind: "every", everySeconds: 3600 } });
	assert.deepEqual(sent, [{ type: "result", ok: false, error: "Schedule prompt must not be empty." }], "empty content sends the error reply");
	assert.deepEqual(ctx.schedules, [existing], "ctx.schedules is unchanged");
	assert.equal(broadcastCalls, 0, "no broadcast for a refused schedule");
});

test("ws-router schedule-toggle: success broadcasts AND sends a direct ok result so the caller's promise settles (review fix)", async () => {
	const sent: ServerMessage[] = [];
	let broadcastCalls = 0;
	const rec = { id: "s1", title: "T", chatId: "7", content: "c", timing: { kind: "every", everySeconds: 3600 }, paused: false, createdAt: 1, nextRunAt: 2 };
	const ctx = {
		schedules: [rec],
		config: { dataDir: mkdtempSync(join(tmpdir(), "pdw-ws-sched-toggle-")) },
	} as unknown as AppContext;
	const socket = {
		active: { id: 7 },
		broadcastSchedules: () => {
			broadcastCalls++;
		},
		send: (payload: ServerMessage) => sent.push(payload),
	} as unknown as WsSession;
	await handleScheduleToggle(ctx, socket, { type: "schedule.toggle", id: "s1" });
	assert.equal(rec.paused, true, "the toggle applied");
	assert.equal(broadcastCalls, 1, "all clients still get the schedules broadcast (unstamped)");
	assert.deepEqual(sent, [{ type: "result", ok: true }], "the sender also gets a direct ok result (stamped by dispatch, settling its wsRequester)");
});

test("ws-router schedule-delete: success broadcasts AND sends a direct ok result (review fix)", async () => {
	const sent: ServerMessage[] = [];
	let broadcastCalls = 0;
	const rec = { id: "s1", title: "T", chatId: "7", content: "c", timing: { kind: "every", everySeconds: 3600 }, paused: false, createdAt: 1, nextRunAt: 2 };
	const ctx = {
		schedules: [rec],
		config: { dataDir: mkdtempSync(join(tmpdir(), "pdw-ws-sched-delete-")) },
	} as unknown as AppContext;
	const socket = {
		active: { id: 7 },
		broadcastSchedules: () => {
			broadcastCalls++;
		},
		send: (payload: ServerMessage) => sent.push(payload),
	} as unknown as WsSession;
	await handleScheduleDelete(ctx, socket, { type: "schedule.delete", id: "s1" });
	assert.deepEqual(ctx.schedules, [], "the schedule was removed");
	assert.equal(broadcastCalls, 1, "all clients still get the schedules broadcast (unstamped)");
	assert.deepEqual(sent, [{ type: "result", ok: true }], "the sender also gets a direct ok result (stamped by dispatch, settling its wsRequester)");
});

test("ws-router push-decide: no open push in this chat is refused with result kind push ok:false", async () => {
	const sent: ServerMessage[] = [];
	const ctx = {
		config: { dataDir: "/nonexistent" },
	} as unknown as AppContext;
	const socket = {
		currentDocs: () => ({}),
		send: (payload: ServerMessage) => sent.push(payload),
	} as unknown as WsSession;
	await handlePushDecide(ctx, socket, { type: "push.decide", taskId: "task-1", key: "push-1", approve: true });
	assert.deepEqual(sent, [{ type: "result", ok: false, kind: "push", taskId: "task-1", key: "push-1", error: "That push is no longer waiting for approval." }], "no open push sends result kind push ok:false");
});

test("ws-router build-status: replies with the session build id", async () => {
	const sent: ServerMessage[] = [];
	const ctx = {} as unknown as AppContext;
	const socket = {
		buildId: "test-build-42",
		send: (payload: ServerMessage) => sent.push(payload),
	} as unknown as WsSession;
	await handleBuildStatus(ctx, socket, { type: "build.status" });
	assert.deepEqual(sent, [{ type: "build", id: "test-build-42" }], "build reply carries socket.buildId");
});

test("ws-router folder-pin: a folder no chat uses is refused with an error and pins are unchanged", async () => {
	const sent: ServerMessage[] = [];
	const ctx = {
		config: { dataDir: "/nonexistent" },
		folderPins: ["a"],
	} as unknown as AppContext;
	const socket = {
		chatRows: () => [{ folder: "a" }],
		send: (payload: ServerMessage) => sent.push(payload),
	} as unknown as WsSession;
	await handleFolderPin(ctx, socket, { type: "folder.pin", folder: "nope", pinned: true });
	assert.deepEqual(sent, [{ type: "result", ok: false, error: "No chat uses that folder." }], "unused folder sends the error reply");
	assert.deepEqual(ctx.folderPins, ["a"], "pins unchanged for a refused pin");
});

test("ws-router folder-order: folders no chat uses are filtered out before saving and the chat list is sent", async () => {
	const sent: ServerMessage[] = [];
	const dataDir = mkdtempSync(join(tmpdir(), "pdw-ws-folder-order-"));
	const chatsPayload = { type: "chats" } as unknown as ServerMessage;
	const ctx = {
		config: { dataDir },
		folderPins: [] as string[],
	} as unknown as AppContext;
	const socket = {
		chatRows: () => [{ folder: "a" }, { folder: "b" }, { folder: "" }],
		chatList: async () => chatsPayload,
		send: (payload: ServerMessage) => sent.push(payload),
	} as unknown as WsSession;
	await handleFolderOrder(ctx, socket, { type: "folder.order", folders: ["b", "nope", "a", ""] });
	assert.deepEqual(ctx.folderPins, ["b", "a"], "only folders a chat uses survive, order preserved");
	assert.deepEqual(sent, [chatsPayload], "the refreshed chat list is sent once");
});

test("ws-router chat-order: only this folder's root chats survive (fork, main, other folder, unknown and duplicate ids dropped), the file is saved and the chat list sent", async () => {
	const sent: ServerMessage[] = [];
	const dataDir = mkdtempSync(join(tmpdir(), "pdw-ws-chat-order-"));
	const chatsPayload = { type: "chats" } as unknown as ServerMessage;
	const ctx = {
		config: { dataDir },
		root: { id: 9 },
		chatOrder: {} as Record<string, number[]>,
	} as unknown as AppContext;
	const socket = {
		chatRows: () => [
			{ id: 1, folder: "work" },
			{ id: 2, folder: "work" },
			{ id: 3, folder: "work", parentId: 1 },
			{ id: 4, folder: "notes" },
			{ id: 9, folder: "work" },
		],
		chatList: async () => chatsPayload,
		send: (payload: ServerMessage) => sent.push(payload),
	} as unknown as WsSession;
	await handleChatOrder(ctx, socket, { type: "chat.order", folder: "work", chats: [2, 3, 4, 99, 2, 9, 1] });
	assert.deepEqual(ctx.chatOrder, { work: [2, 1] }, "fork 3 follows its parent, main 9 stays last by rule, 4/99 are not work roots, duplicate 2 keeps first place");
	assert.deepEqual(loadChatOrder(dataDir), { work: [2, 1] }, "the order is persisted to chat-order.json");
	assert.deepEqual(sent, [chatsPayload], "the refreshed chat list is sent once");
});

test("ws-router chat-order: a folder no chat uses is refused and the saved order is unchanged", async () => {
	const sent: ServerMessage[] = [];
	const ctx = {
		config: { dataDir: "/nonexistent" },
		root: { id: 9 },
		chatOrder: { work: [1] },
	} as unknown as AppContext;
	const socket = {
		chatRows: () => [{ id: 1, folder: "work" }],
		send: (payload: ServerMessage) => sent.push(payload),
	} as unknown as WsSession;
	await handleChatOrder(ctx, socket, { type: "chat.order", folder: "nope", chats: [1] });
	assert.deepEqual(sent, [{ type: "result", ok: false, error: "No chat uses that folder." }], "unused folder sends the error reply");
	assert.deepEqual(ctx.chatOrder, { work: [1] }, "saved order unchanged for a refused reorder");
});

test("ws-router chat-order: an empty cleaned list deletes the folder key (back to the default order)", async () => {
	const sent: ServerMessage[] = [];
	const dataDir = mkdtempSync(join(tmpdir(), "pdw-ws-chat-order-"));
	const chatsPayload = { type: "chats" } as unknown as ServerMessage;
	const ctx = {
		config: { dataDir },
		root: { id: 9 },
		chatOrder: { work: [2, 1] } as Record<string, number[]>,
	} as unknown as AppContext;
	const socket = {
		chatRows: () => [{ id: 1, folder: "work" }, { id: 2, folder: "work" }],
		chatList: async () => chatsPayload,
		send: (payload: ServerMessage) => sent.push(payload),
	} as unknown as WsSession;
	await handleChatOrder(ctx, socket, { type: "chat.order", folder: "work", chats: [] });
	assert.deepEqual(ctx.chatOrder, {}, "the folder key is deleted, so the folder falls back to newest-first");
	assert.deepEqual(loadChatOrder(dataDir), {});
	assert.deepEqual(sent, [chatsPayload]);
});


test("ws-router chat-order: a non-array chats payload is refused and the saved order is unchanged", async () => {
	const sent: ServerMessage[] = [];
	const ctx = {
		config: { dataDir: "/nonexistent" },
		root: { id: 9 },
		chatOrder: { work: [2, 1] },
	} as unknown as AppContext;
	const socket = {
		chatRows: () => [{ id: 1, folder: "work" }, { id: 2, folder: "work" }],
		send: (payload: ServerMessage) => sent.push(payload),
	} as unknown as WsSession;
	await handleChatOrder(ctx, socket, { type: "chat.order", folder: "work", chats: "2,1" as unknown as number[] });
	assert.deepEqual(sent, [{ type: "result", ok: false, error: "Chats must be an array." }], "non-array payload sends the error reply");
	assert.deepEqual(ctx.chatOrder, { work: [2, 1] }, "saved order unchanged, not wiped by a malformed payload");
});

test("ws-router folder-rename: handler wiring moves the chatOrder key to the new folder and persists it", async () => {
	const sent: ServerMessage[] = [];
	const dataDir = mkdtempSync(join(tmpdir(), "pdw-ws-folder-rename-order-"));
	const chatsPayload = { type: "chats" } as unknown as ServerMessage;
	const ctx = {
		config: { dataDir },
		backend: { replaceKind: () => {} },
		chatFolders: { "1": "work", "2": "work", "3": "notes" },
		workspaceConfigs: { work: {} },
		folderPins: [] as string[],
		voiceChats: {} as Record<string, string>,
		chatOrder: { work: [2, 1], notes: [3] },
		folderRules: { renameFolder: () => {} },
	} as unknown as AppContext;
	const socket = {
		chatUsesFolder: () => true,
		renameFolderOnRunner: async () => true,
		applyFolder: async () => {},
		chatList: async () => chatsPayload,
		send: (payload: ServerMessage) => sent.push(payload),
	} as unknown as WsSession;
	await handleFolderRename(ctx, socket, { type: "folder.rename", folder: "work", newFolder: "jobs" });
	assert.deepEqual(ctx.chatOrder, { notes: [3], jobs: [2, 1] }, "order key migrated work -> jobs, notes untouched");
	assert.deepEqual(loadChatOrder(dataDir), { notes: [3], jobs: [2, 1] }, "migrated order persisted");
	assert.deepEqual(sent, [{ type: "folder-renamed", folder: "work", newFolder: "jobs" }, chatsPayload], "renamed reply then chat list sent");
});

test("ws-router folder-delete: handler wiring drops the chatOrder key via the plan and persists it", async () => {
	const sent: ServerMessage[] = [];
	const dataDir = mkdtempSync(join(tmpdir(), "pdw-ws-folder-delete-order-"));
	const chatsPayload = { type: "chats" } as unknown as ServerMessage;
	const index = new ConversationIndex();
	index.add({ id: 1, parentId: null, taskOwned: false });
	index.add({ id: 2, parentId: null, taskOwned: false });
	index.add({ id: 3, parentId: null, taskOwned: false });
	const ctx = {
		config: { dataDir },
		backend: { replaceKind: () => {} },
		conversationIndex: index,
		chatState: { forget: () => {} },
		chatActivity: {},
		subagentParents: {},
		titles: {},
		chatInstructions: {},
		hiddenChats: new Set<string>(),
		chatFolders: { "1": "work", "2": "work", "3": "notes" },
		workspaceConfigs: { work: {} },
		folderPins: ["work", "notes"],
		voiceChats: { work: "1" } as Record<string, string>,
		chatOrder: { work: [2, 1], notes: [3] },
		folderRules: { set: () => {}, forgetLegacy: () => {} },
	} as unknown as AppContext;
	const socket = {
		active: { id: 3 },
		chatUsesFolder: () => true,
		reauthed: () => true,
		deleteFolderOnRunner: async () => true,
		removeSchedulesFor: () => {},
		chatList: async () => chatsPayload,
		send: (payload: ServerMessage) => sent.push(payload),
	} as unknown as WsSession;
	await handleFolderDelete(ctx, socket, { type: "folder.delete", folder: "work" });
	assert.deepEqual(ctx.chatOrder, { notes: [3] }, "work order key dropped via plan.chatOrder, notes untouched");
	assert.deepEqual(loadChatOrder(dataDir), { notes: [3] }, "pruned order persisted");
	assert.deepEqual([...ctx.hiddenChats].sort(), ["1", "2"], "folder chats hidden");
	assert.deepEqual(sent, [{ type: "folder-deleted", folder: "work" }, chatsPayload], "deleted reply then chat list sent");
});

test("ws-router mcp-reconnect: reconnecting through ctx.mcp replies with the session mcpReply (no token window needed)", async () => {
	const sent: ServerMessage[] = [];
	const reply = { type: "mcp", servers: [], configs: {}, configErrors: [] } as unknown as ServerMessage;
	let reconnected: string | undefined;
	const ctx = {
		mcp: {
			reconnect: async (name: string) => {
				reconnected = name;
				return undefined;
			},
		},
	} as unknown as AppContext;
	const socket = {
		reauthed: () => false,
		mcpReply: () => reply,
		send: (payload: ServerMessage) => sent.push(payload),
	} as unknown as WsSession;
	await handleMcpReconnect(ctx, socket, { type: "mcp.reconnect", name: "srv-1" });
	assert.equal(reconnected, "srv-1", "ctx.mcp.reconnect called with the message name");
	assert.deepEqual(sent, [reply], "the session mcpReply is sent after a successful reconnect");
});

test("ws-router dispatch stamps a valid requestId onto a direct result reply", async () => {
	const sent: ServerMessage[] = [];
	const socket = {
		currentDocs: () => ({}),
		send: (payload: ServerMessage) => sent.push(payload),
	} as unknown as WsSession;
	await dispatchWsMessage({} as unknown as AppContext, socket, JSON.stringify({ type: "push.decide", taskId: 1, key: "k", approve: true, requestId: "abc-1" }));
	assert.equal(sent.length, 1, "one reply sent");
	assert.equal(sent[0].type, "result", "the refusal is a unified result");
	assert.equal((sent[0] as { kind?: string }).kind, "push", "the refusal carries kind push");
	assert.equal((sent[0] as { requestId?: string }).requestId, "abc-1", "the requestId is echoed on the direct reply");
});

test("ws-router dispatch ignores malformed requestIds (number, empty, over 128 chars)", async () => {
	for (const bad of [42, "", "x".repeat(129)]) {
		const sent: ServerMessage[] = [];
		const socket = {
			currentDocs: () => ({}),
			send: (payload: ServerMessage) => sent.push(payload),
		} as unknown as WsSession;
		await dispatchWsMessage({} as unknown as AppContext, socket, JSON.stringify({ type: "push.decide", taskId: 1, key: "k", approve: true, requestId: bad }));
		assert.equal(sent.length, 1, "one reply for malformed requestId case");
		assert.ok(!("requestId" in sent[0]), "malformed requestId is never stamped");
	}
});

test("ws-router dispatch stamps direct replies of every type when requestId present (build, MED-2)", async () => {
	const sent: ServerMessage[] = [];
	const socket = {
		buildId: "b1",
		send: (payload: ServerMessage) => sent.push(payload),
	} as unknown as WsSession;
	await dispatchWsMessage({} as unknown as AppContext, socket, JSON.stringify({ type: "build.status", requestId: "abc-1" }));
	assert.equal(sent.length, 1, "one reply sent");
	assert.equal(sent[0].type, "build", "the build reply type is unchanged");
	assert.equal((sent[0] as { id?: string }).id, "b1", "its id field still carries the build id");
	assert.equal((sent[0] as { requestId?: string }).requestId, "abc-1", "direct replies are stamped with the requestId (MED-2 stamp-all)");
});

test("ws-router dispatch stamps its own unknown-message reply when the frame carried a valid requestId", async () => {
	const sent: ServerMessage[] = [];
	const socket = { send: (payload: ServerMessage) => sent.push(payload) } as unknown as WsSession;
	await dispatchWsMessage({} as unknown as AppContext, socket, JSON.stringify({ type: "no-such-type", requestId: "u1" }));
	assert.deepEqual(sent, [{ type: "result", ok: false, error: "unknown message", requestId: "u1" }], "router own reply is stamped");
});

test("ws-router dispatch stamps its validation refusal when the frame carried a valid requestId", async () => {
	const sent: ServerMessage[] = [];
	const socket = { send: (payload: ServerMessage) => sent.push(payload) } as unknown as WsSession;
	await dispatchWsMessage({} as unknown as AppContext, socket, JSON.stringify({ type: "mcp.add", name: "x", config: 5, requestId: "v1" }));
	assert.deepEqual(sent, [{ type: "result", ok: false, error: "config must be an object", requestId: "v1" }], "validation refusal is stamped");
});

test("ws-router dispatch stamps the direct refusal but never the broadcastToChat push-allow resend", async () => {
	const sent: ServerMessage[] = [];
	const broadcasts: { chatId: string; payload: ServerMessage }[] = [];
	const dataDir = mkdtempSync(join(tmpdir(), "pdw-ws-push-allow-"));
	const ctx = { config: { dataDir } } as unknown as AppContext;
	const socket = {
		active: { id: 7 },
		effectiveFolderOf: () => "fold",
		reauthed: () => false,
		pushAllowState: () => false,
		refusal: (what: string) => ({ type: "result", ok: false, error: "refused: " + what }),
		broadcastToChat: (chatId: string, payload: ServerMessage) => broadcasts.push({ chatId, payload }),
		send: (payload: ServerMessage) => sent.push(payload),
	} as unknown as WsSession;
	await dispatchWsMessage(ctx, socket, JSON.stringify({ type: "push.allow-set", on: true, requestId: "b1" }));
	assert.deepEqual(broadcasts, [{ chatId: "7", payload: { type: "push-allow", conversationId: "7", on: false } }], "the broadcast resend is unstamped");
	assert.deepEqual(sent, [{ type: "result", ok: false, error: "refused: change push permissions", requestId: "b1" }], "the direct refusal reply is stamped");
});

test("ws-router dispatch stamps the push.allow-set SUCCESS reply (broadcast stays unstamped)", async () => {
	const sent: ServerMessage[] = [];
	const broadcasts: [string, boolean][] = [];
	const setCalls: [string, boolean][] = [];
	const dataDir = mkdtempSync(join(tmpdir(), "pdw-ws-push-allow-ok-"));
	const ctx = { config: { dataDir } } as unknown as AppContext;
	const socket = {
		active: { id: 7 },
		effectiveFolderOf: () => "fold",
		reauthed: () => true,
		setFolderPushAllow: (folder: string, on: boolean) => setCalls.push([folder, on]),
		broadcastPushAllow: (folder: string, on: boolean) => broadcasts.push([folder, on]),
		send: (payload: ServerMessage) => sent.push(payload),
	} as unknown as WsSession;
	await dispatchWsMessage(ctx, socket, JSON.stringify({ type: "push.allow-set", on: true, requestId: "b2" }));
	assert.deepEqual(setCalls, [["fold", true]], "the folder setting was saved");
	assert.deepEqual(broadcasts, [["fold", true]], "other tabs get the unstamped broadcast");
	assert.deepEqual(sent, [{ type: "result", ok: true, kind: "push", requestId: "b2" }], "the originator gets exactly one stamped success reply (no 30s timeout)");
});

// Reviewer LOW-1/2/3 (PR #430 review): dispatchWsMessage itself, exercised end to end.
test("ws-router dispatch: bad json and unknown types (including prototype keys) are answered; routed types reach their handler", async () => {
	const sent: ServerMessage[] = [];
	const ctx = {} as unknown as AppContext;
	const socket = {
		buildId: "test-build-9",
		send: (payload: ServerMessage) => sent.push(payload),
	} as unknown as WsSession;
	await dispatchWsMessage(ctx, socket, "not json{");
	await dispatchWsMessage(ctx, socket, JSON.stringify({ type: "nope" }));
	await dispatchWsMessage(ctx, socket, JSON.stringify({ type: "constructor" }));
	await dispatchWsMessage(ctx, socket, JSON.stringify({ type: "toString" }));
	await dispatchWsMessage(ctx, socket, JSON.stringify({ type: "__proto__" }));
	await dispatchWsMessage(ctx, socket, JSON.stringify({ type: "build.status" }));
	assert.deepEqual(sent, [
		{ type: "result", ok: false, error: "bad json" },
		{ type: "result", ok: false, error: "unknown message" },
		{ type: "result", ok: false, error: "unknown message" },
		{ type: "result", ok: false, error: "unknown message" },
		{ type: "result", ok: false, error: "unknown message" },
		{ type: "build", id: "test-build-9" },
	], "bad json, unrouted and prototype-key types are refused; a routed type runs its handler");
});

test("ws-router dispatch: empty, whitespace-only and non-string submits fall through to unknown message (legacy predicate)", async () => {
	const sent: ServerMessage[] = [];
	let submitCalls = 0;
	const ctx = {} as unknown as AppContext;
	const socket = {
		active: { submit: async () => { submitCalls++; } },
		send: (payload: ServerMessage) => sent.push(payload),
	} as unknown as WsSession;
	for (const content of ["", "   ", 123, null, undefined]) {
		await dispatchWsMessage(ctx, socket, JSON.stringify({ type: "chat.submit", content }));
	}
	assert.equal(submitCalls, 0, "no unusable submit reaches the harness");
	assert.equal(sent.length, 5, "one reply per unusable submit");
	assert.ok(sent.every((m) => m.type === "result" && (m as { ok?: boolean }).ok === false && (m as { error?: string }).error === "unknown message"), "every unusable submit answers unknown message");
});

test("ws-router dispatch: a throwing handler is answered with the publicError reply", async () => {
	const sent: ServerMessage[] = [];
	const ctx = {} as unknown as AppContext;
	const socket = {
		send: (payload: ServerMessage) => sent.push(payload),
	} as unknown as WsSession;
	// V0-2 flip: voice.tts left the main socket; auth.status on this stub throws (no authPayload).
	await dispatchWsMessage(ctx, socket, JSON.stringify({ type: "auth.status" }));
	assert.equal(sent.length, 1, "one reply for the throwing handler");
	assert.equal(sent[0].type, "result", "the reply is a unified result");
	assert.match((sent[0] as { error?: string }).error ?? "", /^Something went wrong \(ref /, "the reply is the generic publicError text");
});

// Arch F PR3-1: the plain-object gate and validateClientMessage inside dispatch.
test("ws-router dispatch: a structurally invalid frame is refused by validation before the handler runs (PR3-1)", async () => {
	const sent: ServerMessage[] = [];
	let addCalls = 0;
	const ctx = {
		mcp: {
			add: async () => {
				addCalls++;
				return undefined;
			},
		},
	} as unknown as AppContext;
	const socket = {
		reauthed: () => false,
		refusal: (what: string) => ({ type: "result", ok: false, error: `refused:${what}` }),
		send: (payload: ServerMessage) => sent.push(payload),
	} as unknown as WsSession;
	await dispatchWsMessage(ctx, socket, JSON.stringify({ type: "mcp.add", name: "srv", config: 5 }));
	assert.deepEqual(sent, [{ type: "result", ok: false, error: "config must be an object" }], "validation refuses with the handler-identical message (not the reauth refusal)");
	assert.equal(addCalls, 0, "the MCP handler never ran");
});

test("ws-router dispatch: mcp.test is reauth-gated and replies mcp-test exactly once (PLAN MK2, reviewer F5a)", async () => {
	const sent: ServerMessage[] = [];
	let testCalls = 0;
	const ctx = {
		mcp: {
			testConnection: async () => {
				testCalls++;
				return { ok: true, tools: ["ping"] };
			},
		},
	} as unknown as AppContext;
	const makeSocket = (authed: boolean) => ({
		reauthed: () => authed,
		refusal: (what: string) => ({ type: "result", ok: false, error: `refused:${what}` }),
		send: (payload: ServerMessage) => sent.push(payload),
	}) as unknown as WsSession;
	const frame = JSON.stringify({ type: "mcp.test", name: "s", config: { url: "http://127.0.0.1:9/mcp" } });
	await dispatchWsMessage(ctx, makeSocket(false), frame);
	assert.deepEqual(sent, [{ type: "result", ok: false, error: "refused:test an MCP server connection" }], "locked socket gets the reauth refusal");
	assert.equal(testCalls, 0, "testConnection never ran while locked");
	sent.length = 0;
	await dispatchWsMessage(ctx, makeSocket(true), frame);
	assert.deepEqual(sent, [{ type: "mcp-test", name: "s", ok: true, tools: ["ping"] }], "authed socket gets exactly one mcp-test reply");
	assert.equal(testCalls, 1, "testConnection ran once authed");
});

test("ws-router dispatch: null, array and primitive frames answer unknown message (PR3-1 gate)", async () => {
	const sent: ServerMessage[] = [];
	const ctx = {} as unknown as AppContext;
	const socket = {
		send: (payload: ServerMessage) => sent.push(payload),
	} as unknown as WsSession;
	await dispatchWsMessage(ctx, socket, "null");
	await dispatchWsMessage(ctx, socket, "[1,2]");
	await dispatchWsMessage(ctx, socket, "\"hello\"");
	await dispatchWsMessage(ctx, socket, "42");
	assert.deepEqual(sent, [
		{ type: "result", ok: false, error: "unknown message" },
		{ type: "result", ok: false, error: "unknown message" },
		{ type: "result", ok: false, error: "unknown message" },
		{ type: "result", ok: false, error: "unknown message" },
	], "non-object frames never reach a handler");
});

test("ws-router dispatch: an object frame without a string type answers unknown message (PR3-1 gate)", async () => {
	const sent: ServerMessage[] = [];
	const ctx = {} as unknown as AppContext;
	const socket = {
		send: (payload: ServerMessage) => sent.push(payload),
	} as unknown as WsSession;
	await dispatchWsMessage(ctx, socket, "{}");
	await dispatchWsMessage(ctx, socket, JSON.stringify({ type: 42 }));
	assert.deepEqual(sent, [
		{ type: "result", ok: false, error: "unknown message" },
		{ type: "result", ok: false, error: "unknown message" },
	], "missing or non-string discriminants never reach a handler");
});

test("ws-router dispatch: a typeless object frame carrying a valid requestId gets its unknown-message reply stamped (review fix)", async () => {
	const sent: ServerMessage[] = [];
	const ctx = {} as unknown as AppContext;
	const socket = {
		send: (payload: ServerMessage) => sent.push(payload),
	} as unknown as WsSession;
	await dispatchWsMessage(ctx, socket, JSON.stringify({ requestId: "t1" }));
	await dispatchWsMessage(ctx, socket, JSON.stringify({ type: 42, requestId: "t2" }));
	assert.deepEqual(sent, [
		{ type: "result", ok: false, error: "unknown message", requestId: "t1" },
		{ type: "result", ok: false, error: "unknown message", requestId: "t2" },
	], "requestId is extracted before the plain-object gate so the refusal can echo it");
});

test("ws-router dispatch alias: legacy folder-pin routes and the shared body sees the canonical type", async () => {
	const sent: ServerMessage[] = [];
	const dataDir = mkdtempSync(join(tmpdir(), "pdw-ws-alias-pin-"));
	const chatsPayload = { type: "chats" } as unknown as ServerMessage;
	const ctx = {
		config: { dataDir },
		folderPins: [] as string[],
	} as unknown as AppContext;
	const socket = {
		chatRows: () => [{ folder: "a" }],
		chatList: async () => chatsPayload,
		send: (payload: ServerMessage) => sent.push(payload),
	} as unknown as WsSession;
	await dispatchWsMessage(ctx, socket, JSON.stringify({ type: "folder-pin", folder: "a", pinned: true }));
	assert.deepEqual(ctx.folderPins, ["a"], "legacy name normalized to folder.pin before the shared body ran");
	assert.deepEqual(sent, [chatsPayload], "the refreshed chat list is sent once");
});

test("ws-router dispatch canonical: mcp.reconnect routes directly (no alias needed)", async () => {
	const sent: ServerMessage[] = [];
	const reply = { type: "mcp", servers: [], configs: {}, configErrors: [] } as unknown as ServerMessage;
	let reconnected: string | undefined;
	const ctx = {
		mcp: {
			reconnect: async (name: string) => {
				reconnected = name;
				return undefined;
			},
		},
	} as unknown as AppContext;
	const socket = {
		reauthed: () => false,
		mcpReply: () => reply,
		send: (payload: ServerMessage) => sent.push(payload),
	} as unknown as WsSession;
	await dispatchWsMessage(ctx, socket, JSON.stringify({ type: "mcp.reconnect", name: "srv-2" }));
	assert.equal(reconnected, "srv-2", "canonical name reaches ctx.mcp.reconnect");
	assert.deepEqual(sent, [reply], "the session mcpReply is sent after a successful reconnect");
});

test("ws-router dispatch alias: legacy mcp-add normalizes before validation (handler never runs)", async () => {
	const sent: ServerMessage[] = [];
	let addCalls = 0;
	const ctx = {
		mcp: {
			add: async () => {
				addCalls += 1;
				return undefined;
			},
		},
	} as unknown as AppContext;
	const socket = {
		reauthed: () => true,
		send: (payload: ServerMessage) => sent.push(payload),
	} as unknown as WsSession;
	await dispatchWsMessage(ctx, socket, JSON.stringify({ type: "mcp-add", name: "x", config: 5 }));
	assert.deepEqual(sent, [{ type: "result", ok: false, error: "config must be an object" }], "validator refuses the normalized frame");
	assert.equal(addCalls, 0, "handler never runs on a validation failure");
});

test("ws-router dispatch alias: legacy push-decide reply still stamps requestId", async () => {
	const sent: ServerMessage[] = [];
	const socket = {
		currentDocs: () => ({}),
		send: (payload: ServerMessage) => sent.push(payload),
	} as unknown as WsSession;
	await dispatchWsMessage({} as unknown as AppContext, socket, JSON.stringify({ type: "push-decide", taskId: 1, key: "k", approve: true, requestId: "alias-1" }));
	assert.equal(sent.length, 1, "one reply sent");
	assert.equal(sent[0].type, "result", "the refusal is a unified result");
	assert.equal((sent[0] as { kind?: string }).kind, "push", "the refusal carries kind push");
	assert.equal((sent[0] as { requestId?: string }).requestId, "alias-1", "the requestId is echoed through the alias");
});

test("ws-router dispatch PR3-6: legacy names normalize across families before validation and handlers", async () => {
	// Validation family: the alias must rewrite before the validator sees the type, so a
	// shape fault answers the canonical handler's refusal, not "unknown message".
	const sentThinking: ServerMessage[] = [];
	await dispatchWsMessage({} as unknown as AppContext, { send: (p: ServerMessage) => sentThinking.push(p) } as unknown as WsSession, JSON.stringify({ type: "thinking", level: "bogus" }));
	assert.deepEqual(sentThinking, [{ type: "result", ok: false, error: "Unknown thinking level." }], "legacy thinking reaches the settings.thinking validator");
	const sentTts: ServerMessage[] = [];
	await dispatchWsMessage({} as unknown as AppContext, { send: (p: ServerMessage) => sentTts.push(p) } as unknown as WsSession, JSON.stringify({ type: "voice-tts", text: 42 }));
	assert.deepEqual(sentTts, [{ type: "result", ok: false, error: "unknown message" }], "V0-2 flip: legacy voice-tts alias removed with the voice socket move, so it is now an unknown message");
	// Handler family: the alias must rewrite before routing, so the canonical secrets
	// handler runs its re-auth refusal (temp dataDir for the audit append).
	const sentSecrets: ServerMessage[] = [];
	const socket = {
		reauthed: () => false,
		send: (p: ServerMessage) => sentSecrets.push(p),
	} as unknown as WsSession;
	const ctx = { config: { dataDir: mkdtempSync(join(tmpdir(), "pdw-ws-alias-")) } } as unknown as AppContext;
	await dispatchWsMessage(ctx, socket, JSON.stringify({ type: "secrets-set", name: "good_name", value: "x" }));
	assert.deepEqual(sentSecrets, [{ type: "result", ok: false, error: "Enter the app token again to change secrets." }], "legacy secrets-set reaches the canonical handler refusal");
});

test("ws-router dispatch PR3-4: a push failure arrives as a stamped result with kind push", async () => {
	const sent: ServerMessage[] = [];
	const socket = {
		currentDocs: () => ({}),
		send: (payload: ServerMessage) => sent.push(payload),
	} as unknown as WsSession;
	await dispatchWsMessage({} as unknown as AppContext, socket, JSON.stringify({ type: "push.decide", taskId: 1, key: "k", approve: true, requestId: "r-1" }));
	assert.deepEqual(sent, [{ type: "result", ok: false, kind: "push", taskId: 1, key: "k", error: "That push is no longer waiting for approval.", requestId: "r-1" }], "stamped unified result with push context");
});

test("ws-router dispatch PR3-4: bad json answers an unstamped result", async () => {
	const sent: ServerMessage[] = [];
	const socket = { send: (payload: ServerMessage) => sent.push(payload) } as unknown as WsSession;
	await dispatchWsMessage({} as unknown as AppContext, socket, "not json {");
	assert.deepEqual(sent, [{ type: "result", ok: false, error: "bad json" }], "bad json is a result with no requestId");
});

test("ws-router dispatch PR3-4: the portal-scan refusal arrives as a reauth result", async () => {
	const sent: ServerMessage[] = [];
	const socket = {
		reauthed: () => false,
		refusal: (what: string) => ({ type: "result", ok: false, reauth: true, error: `Enter the app token again to ${what}.` }),
		send: (payload: ServerMessage) => sent.push(payload),
	} as unknown as WsSession;
	await dispatchWsMessage({} as unknown as AppContext, socket, JSON.stringify({ type: "portal.scan", host: "example.test" }));
	assert.deepEqual(sent, [{ type: "result", ok: false, reauth: true, error: "Enter the app token again to scan a host for its key." }], "refusal is a reauth result");
});

test("ws-router PR3-4: delegate-cancel with an invalid id answers result kind delegate-cancel", async () => {
	const sent: ServerMessage[] = [];
	const socket = { send: (payload: ServerMessage) => sent.push(payload) } as unknown as WsSession;
	await handleDelegateCancel({} as unknown as AppContext, socket, { type: "delegate.cancel", conversationId: -1 });
	assert.deepEqual(sent, [{ type: "result", ok: false, kind: "delegate-cancel", conversationId: -1 }], "invalid cancel id is a delegate-cancel result");
});

test("ws-router PR3-4: answer with no open question answers result kind answer", async () => {
	const sent: ServerMessage[] = [];
	const socket = {
		currentDocs: () => ({}),
		send: (payload: ServerMessage) => sent.push(payload),
	} as unknown as WsSession;
	await handleAnswer({} as unknown as AppContext, socket, { type: "question.answer", taskId: 7, key: "q1", text: "hi" });
	assert.deepEqual(sent, [{ type: "result", ok: false, kind: "answer", taskId: 7, key: "q1", error: "That question is no longer open." }], "no open question is an answer result");
});

// PLAN LE1: load-earlier paging. The handler reads only the chat open on the
// socket (socket.active), pages descending from just below the client's oldest
// held entry, and replies ascending with hasMore from the scan continuation.
test("ws-router earlier: pages descending below the cursor and replies ascending with hasMore", async () => {
	const sent: ServerMessage[] = [];
	const calls: unknown[][] = [];
	const socket = {
		active: {
			id: 7,
			entries: async (...args: unknown[]) => {
				calls.push(args);
				return { items: [{ id: 90 }, { id: 80 }], next: { after: 80 } };
			},
		},
		send: (payload: ServerMessage) => sent.push(payload),
	} as unknown as WsSession;
	// conversationId 999 on purpose: the reply must still be scoped to the open chat (id 7).
	await handleEarlier({} as unknown as AppContext, socket, { type: "chat.earlier", conversationId: 999, beforeEntryId: 100 });
	assert.equal(calls.length, 1, "exactly one entries scan");
	assert.deepEqual(calls[0][0], { order: "descending", maxEntryId: 99 }, "exclusive cursor becomes the inclusive bound minus one");
	assert.equal(calls[0][1], EARLIER_PAGE_SIZE, "page size is the exported constant");
	assert.equal(calls[0][2], undefined, "first page: no cursor");
	assert.ok(calls[0][3] !== undefined && calls[0][3] !== null, "a context is passed");
	assert.deepEqual(sent, [{ type: "view-earlier", conversationId: 7, entries: [{ id: 80 }, { id: 90 }], hasMore: true }], "ascending reply scoped to the open chat");
});

test("ws-router earlier: an empty page at the start replies hasMore false", async () => {
	const sent: ServerMessage[] = [];
	const socket = {
		active: {
			id: 7,
			entries: async () => ({ items: [], next: undefined }),
		},
		send: (payload: ServerMessage) => sent.push(payload),
	} as unknown as WsSession;
	await handleEarlier({} as unknown as AppContext, socket, { type: "chat.earlier", conversationId: 7, beforeEntryId: 5 });
	assert.deepEqual(sent, [{ type: "view-earlier", conversationId: 7, entries: [], hasMore: false }], "nothing earlier: empty entries, no continuation");
});

test("ws-router earlier: an invalid cursor is refused and entries() is never called", async () => {
	for (const bad of [0, -3, 1.5]) {
		const sent: ServerMessage[] = [];
		let scans = 0;
		const socket = {
			active: { id: 7, entries: async () => { scans++; return { items: [], next: undefined }; } },
			send: (payload: ServerMessage) => sent.push(payload),
		} as unknown as WsSession;
		await handleEarlier({} as unknown as AppContext, socket, { type: "chat.earlier", conversationId: 7, beforeEntryId: bad });
		assert.equal(scans, 0, `cursor ${bad}: no scan`);
		assert.deepEqual(sent, [{ type: "result", ok: false, error: "That earlier page cannot be loaded." }], `cursor ${bad}: exact refusal`);
	}
});

test("ws-router dispatch earlier: a non-numeric cursor is refused by validation before the handler", async () => {
	const sent: ServerMessage[] = [];
	const socket = {
		active: { id: 7, entries: async () => assert.fail("entries must not be called") },
		send: (payload: ServerMessage) => sent.push(payload),
	} as unknown as WsSession;
	await dispatchWsMessage({} as unknown as AppContext, socket, JSON.stringify({ type: "chat.earlier", conversationId: 7, beforeEntryId: "soon" }));
	assert.deepEqual(sent, [{ type: "result", ok: false, error: "That earlier page cannot be loaded." }], "validation refusal, same string as the handler");
});
