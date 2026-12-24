import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AppContext } from "../src/app-context.ts";
import { handleRename } from "../src/ws/handlers-chat.ts";
import { ConversationIndex } from "../src/chats/conversation-index.ts";
import type { WsSession } from "../src/ws/session.ts";
import type { ServerMessage } from "../shared/protocol.ts";

// CHAT-RENAME (agent_b): chat.rename sets the app-side title for a chat
// (src/chats/chats.ts titles, keyed by conversation id), persists it via
// saveTitles, OK-replies, and resends the chat list so the sidebar refreshes.
// Fake ctx/socket per tests/ws-router.test.ts; only touched fields stubbed.

function makeCtx(dataDir: string, saved: [string, Map<string, string>][]) {
	const conversationIndex = new ConversationIndex();
	conversationIndex.add({ id: 2, parentId: null, taskOwned: false });
	conversationIndex.add({ id: 3, parentId: 2, taskOwned: true });
	return {
		config: { dataDir },
		backend: {
			loadKind: () => [],
			replaceKind: (kind: string, rows: Map<string, string>) => saved.push([kind, rows]),
		},
		titles: { "2": "Old name", "3": "Child chat" } as Record<string, string>,
		conversationIndex,
	} as unknown as AppContext;
}

function makeSocket(sent: ServerMessage[], chatsPayload: ServerMessage) {
	return {
		chatList: async () => chatsPayload,
		send: (payload: ServerMessage) => sent.push(payload),
	} as unknown as WsSession;
}

test("chat-rename: a known chat is trimmed, stored, persisted, OK-replied and the list resent", async () => {
	const sent: ServerMessage[] = [];
	const saved: [string, Map<string, string>][] = [];
	const dataDir = mkdtempSync(join(tmpdir(), "pdw-chat-rename-"));
	const chatsPayload = { type: "chats" } as unknown as ServerMessage;
	const ctx = makeCtx(dataDir, saved);
	await handleRename(ctx, makeSocket(sent, chatsPayload), { type: "chat.rename", conversationId: 2, title: "  New name  " });
	assert.equal(ctx.titles["2"], "New name", "trimmed title stored under the chat id key");
	assert.equal(saved.length, 1, "titles persisted once");
	assert.equal(saved[0][0], "titles");
	assert.equal(saved[0][1].get("2"), "New name", "persisted titles carry the new name");
	assert.deepEqual(sent, [{ type: "result", ok: true }, chatsPayload], "OK reply first, then the refreshed chat list");
});

test("chat-rename: a long title is capped at 80 chars (schedules/fork precedent)", async () => {
	const sent: ServerMessage[] = [];
	const saved: [string, Map<string, string>][] = [];
	const ctx = makeCtx("/nonexistent", saved);
	const chatsPayload = { type: "chats" } as unknown as ServerMessage;
	await handleRename(ctx, makeSocket(sent, chatsPayload), { type: "chat.rename", conversationId: 2, title: "x".repeat(100) });
	assert.equal(ctx.titles["2"].length, 80);
});

test("chat-rename: an unknown chat is refused and nothing is stored or persisted", async () => {
	const sent: ServerMessage[] = [];
	const saved: [string, Map<string, string>][] = [];
	const ctx = makeCtx("/nonexistent", saved);
	const chatsPayload = { type: "chats" } as unknown as ServerMessage;
	await handleRename(ctx, makeSocket(sent, chatsPayload), { type: "chat.rename", conversationId: 99, title: "Nope" });
	assert.deepEqual(sent, [{ type: "result", ok: false, error: "Chat not found." }]);
	assert.deepEqual(ctx.titles, { "2": "Old name", "3": "Child chat" }, "titles unchanged");
	assert.equal(saved.length, 0, "nothing persisted");
});

test("chat-rename: an empty-after-trim title is refused and the old title kept", async () => {
	const sent: ServerMessage[] = [];
	const saved: [string, Map<string, string>][] = [];
	const ctx = makeCtx("/nonexistent", saved);
	const chatsPayload = { type: "chats" } as unknown as ServerMessage;
	await handleRename(ctx, makeSocket(sent, chatsPayload), { type: "chat.rename", conversationId: 2, title: "   " });
	assert.deepEqual(sent, [{ type: "result", ok: false, error: "Title cannot be empty." }]);
	assert.equal(ctx.titles["2"], "Old name");
	assert.equal(saved.length, 0);
});

test("chat-rename: a malformed conversation id is refused", async () => {
	const sent: ServerMessage[] = [];
	const saved: [string, Map<string, string>][] = [];
	const ctx = makeCtx("/nonexistent", saved);
	const chatsPayload = { type: "chats" } as unknown as ServerMessage;
	await handleRename(ctx, makeSocket(sent, chatsPayload), { type: "chat.rename", conversationId: "2" as unknown as number, title: "Nope" });
	assert.deepEqual(sent, [{ type: "result", ok: false, error: "Chat not found." }]);
	assert.equal(saved.length, 0);
});

test("chat-rename: a subagent (child) chat title can be renamed too (display-only, keyed the same)", async () => {
	const sent: ServerMessage[] = [];
	const saved: [string, Map<string, string>][] = [];
	const ctx = makeCtx("/nonexistent", saved);
	const chatsPayload = { type: "chats" } as unknown as ServerMessage;
	await handleRename(ctx, makeSocket(sent, chatsPayload), { type: "chat.rename", conversationId: 3, title: "Kid chat" });
	assert.equal(ctx.titles["3"], "Kid chat");
	assert.deepEqual(sent, [{ type: "result", ok: true }, chatsPayload]);
});

test("chat-rename UI pins: header click-to-edit sends chat.rename and retitles the open chat", () => {
	const appJs = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
	const indexHtml = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
	assert.match(indexHtml, /id="title"[^>]*title="Click to rename"/, "h1#title advertises the rename affordance");
	assert.match(appJs, /titleEl\.addEventListener\("click"/, "clicking the header title starts the edit");
	const at = appJs.indexOf("\"chat.rename\"");
	assert.ok(at > 0, "the client sends chat.rename");
	assert.match(appJs.slice(at, at + 800), /titleEl\.textContent/, "on success the open header title updates without a reopen");
	assert.match(appJs.slice(at, at + 800), /appState\.openId/, "the header only updates when the renamed chat is the open one");
});
