// Arch F5-1 pins: the pre-harness stage order inside src/bootstrap.ts, and the server.ts
// call-site order (bootstrapPreHarness before openHarness, whose closures capture pre only).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { pruneChatMapsFor } from "../src/bootstrap.ts";
import { ConversationIndex } from "../src/chats/conversation-index.ts";
import type { OpenedAppContext } from "../src/app-context.ts";
import { loadChatOrder } from "../src/folders/chat-order.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const bootstrap = readFileSync(join(root, "src", "bootstrap.ts"), "utf8");
const server = readFileSync(join(root, "src", "server.ts"), "utf8");

test("F5-1: bootstrapPreHarness stages run in order (backend < folder-migration < retire < folder load < subagent parents < conversation index)", () => {
	const chain = [
		"sharedChatStateBackend(",
		"migrateFolderlessChats(",
		"retireChatStateLegacy(",
		"loadChatFolders(",
		"loadSubagentParents(",
		"new ConversationIndex(",
	];
	let prev = -1;
	for (const mark of chain) {
		const at = bootstrap.indexOf(mark);
		assert.ok(at > prev, `${mark} must appear after the previous bootstrap stage (prev=${prev}, at=${at})`);
		prev = at;
	}
});

test("F5-1: server awaits bootstrapPreHarness before openHarness, and the openHarness arguments read no ctx", () => {
	const bootAt = server.indexOf("await bootstrapPreHarness(");
	const openAt = server.indexOf("await openHarness(");
	assert.ok(bootAt > 0 && openAt > bootAt, "bootstrapPreHarness is awaited before openHarness runs its resume closures");
	// PR5-1 flip (same strength): openHarness takes one named-options object now; the bundle terminator pin follows it.
	const argsEnd = server.indexOf("harnessSettings: pre.harnessSettings", openAt);
	assert.ok(argsEnd > openAt, "openHarness receives the pre.harnessSettings bundle");
	const args = server.slice(openAt, argsEnd);
	assert.ok(!args.includes("ctx."), "pre-harness closures capture pre only, never ctx (TDZ rule)");
	assert.ok(!args.includes("post."), "openHarness options capture pre only, never post (TDZ rule)");
	assert.ok(!args.includes("opened."), "openHarness options capture pre only, never opened (TDZ rule)");
});

test("F5-2: OpenedAppContext has no index signature (explicit fields only)", () => {
	const appContext = readFileSync(join(root, "src", "app-context.ts"), "utf8");
	assert.doesNotMatch(appContext, /^\s*\[\w+:\s*string\]\s*:/m, "no field-level [key: string] index signature on OpenedAppContext");
});

test("F5-2: server awaits bootstrapPostHarness after openHarness (post stage consumes opened harness)", () => {
	const openAt = server.indexOf("await openHarness(");
	const postAt = server.indexOf("await bootstrapPostHarness(");
	assert.ok(openAt > 0 && postAt > openAt, "bootstrapPostHarness is awaited after openHarness returns");
});

test("F5-2: pruneChatMapsFor with a fake ctx prunes every per-chat map, tombstones, forgets, and saves changed kinds", () => {
	const savedKinds: string[] = [];
	const backend = { replaceKind: (kind: string) => savedKinds.push(kind) };
	const index = new ConversationIndex();
	index.add({ id: 7, parentId: null, taskOwned: false });
	index.add({ id: 8, parentId: null, taskOwned: false });
	const forgotten: string[] = [];
	const ctx = {
		config: { dataDir: "/nonexistent" },
		backend,
		conversationIndex: index,
		chatState: { forget: (ids: Set<string>) => forgotten.push(...ids) },
		chatActivity: { "7": 111, "8": 222 },
		// Key-only prune: chat 9's entry points at deleted parent 7 and survives (Bug H).
		subagentParents: { "7": { role: "x", parentId: "1" }, "9": { role: "y", parentId: "7" } },
		titles: { "7": "gone", "8": "kept" },
		chatInstructions: { "7": "gone" },
		chatFolders: { "7": "fold-a", "8": "fold-b" },
		voiceChats: { "fold-a": "7", "fold-b": "8" },
	} as unknown as OpenedAppContext;
	pruneChatMapsFor(ctx, new Set(["7"]));
	assert.deepEqual(index.all().map((c) => c.id), [8], "deleted chat tombstoned out of the index");
	index.add({ id: 7, parentId: null, taskOwned: false });
	assert.deepEqual(index.all().map((c) => c.id), [8], "a late add cannot resurrect a tombstoned chat");
	assert.deepEqual(forgotten, ["7"], "chatState.forget called once with the deleted ids");
	assert.deepEqual(ctx.chatActivity, { "8": 222 });
	assert.deepEqual(ctx.subagentParents, { "9": { role: "y", parentId: "7" } }, "child entry pointing at the deleted parent survives (key-only)");
	assert.deepEqual(ctx.titles, { "8": "kept" });
	assert.deepEqual(ctx.chatInstructions, {});
	assert.deepEqual(ctx.chatFolders, { "8": "fold-b" });
	assert.deepEqual(ctx.voiceChats, { "fold-b": "8" }, "voice chat removed by value");
	assert.deepEqual([...savedKinds].sort(), ["chatActivity", "chatFolders", "chatInstructions", "subagentParents", "titles", "voiceChats"], "every changed kind saved through the backend");
	pruneChatMapsFor(ctx, new Set());
	assert.deepEqual(forgotten, ["7"], "empty delete set is a no-op");
});

test("CHAT-REORDER: pruneChatMapsFor drops deleted ids from every chatOrder list, deletes emptied folder keys, and persists", () => {
	const dataDir = mkdtempSync(join(tmpdir(), "pdw-bootstrap-chat-order-"));
	const index = new ConversationIndex();
	index.add({ id: 7, parentId: null, taskOwned: false });
	index.add({ id: 8, parentId: null, taskOwned: false });
	const ctx = {
		config: { dataDir },
		backend: { replaceKind: () => {} },
		conversationIndex: index,
		chatState: { forget: () => {} },
		chatActivity: {},
		subagentParents: {},
		titles: {},
		chatInstructions: {},
		chatFolders: { "7": "work", "8": "work" },
		voiceChats: {},
		chatOrder: { work: [7, 8], notes: [7] },
	} as unknown as OpenedAppContext;
	pruneChatMapsFor(ctx, new Set(["7"]));
	assert.deepEqual(ctx.chatOrder, { work: [8] }, "deleted id dropped from work; notes list emptied so its key is deleted");
	assert.deepEqual(loadChatOrder(dataDir), { work: [8] }, "pruned order persisted to chat-order.json");
});

test("PR2-1 (F5-3): ctx.runtime is assembled after the registry and before listen; shutdown reads ctx.runtime", () => {
	const assignAt = server.indexOf("ctx.runtime = {");
	const listenAt = server.indexOf("ctx.runtime.server.listen(");
	assert.ok(assignAt > 0 && listenAt > assignAt, "runtime assignment precedes listen");
	const shutdownAt = server.indexOf("const shutdown = async");
	assert.ok(shutdownAt > listenAt, "shutdown defined after listen");
	const shutdownBody = server.slice(shutdownAt, server.indexOf('process.on("SIGTERM", shutdown);', shutdownAt));
	assert.ok(shutdownBody.includes("ctx.runtime.wss.clients"), "shutdown closes sockets via ctx.runtime");
	assert.ok(shutdownBody.includes("ctx.runtime.server.close()"), "shutdown closes server via ctx.runtime");
	assert.ok(shutdownBody.includes("ctx.runtime.workingTracker.stopAll()"), "shutdown stops tracker via ctx.runtime");
	assert.ok(shutdownBody.includes("ctx.runtime.sharedChatWatches.stopAll()"), "shutdown stops registry via ctx.runtime");
});
