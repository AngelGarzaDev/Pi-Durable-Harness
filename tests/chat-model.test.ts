// Per-chat model override: the settings.json store, the overlay/clamp, and the server wiring pins
// (workspaceReply opts out, fork copies before applyChat, no delete pruning).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ChatModelSettings, withChatModel, type ChatModel } from "../src/chats/chat-model.ts";
import { closeSharedChatStateBackend } from "../src/chats/chat-state-shared.ts";
import { readSettingsFile, writeSettingsFile, type ChatSettings, type ModelInfo } from "../src/chats/settings.ts";

function tempDir(prefix: string): string {
	return mkdtempSync(join(tmpdir(), prefix));
}

test("store: set, read back, absent is undefined, other chats unaffected", () => {
	const dir = tempDir("pdw-chatmodel-");
	const store = new ChatModelSettings(dir);
	assert.equal(store.get(1), undefined, "no override yet");
	store.update(1, { provider: "openai", modelId: "gpt-4.1" });
	assert.deepEqual(store.get(1), { provider: "openai", modelId: "gpt-4.1" });
	assert.equal(store.get(2), undefined, "other chats unaffected");
	// A fresh instance reads the same file back.
	assert.deepEqual(new ChatModelSettings(dir).get(1), { provider: "openai", modelId: "gpt-4.1" });
});

test("store: clearing deletes the chat's key and leaves other chats alone", () => {
	const dir = tempDir("pdw-chatmodel-clear-");
	const store = new ChatModelSettings(dir);
	store.update(1, { provider: "openai", modelId: "gpt-4.1" });
	store.update(2, { provider: "meta", modelId: "muse-ember-1.0" });
	store.update(1, null);
	assert.equal(store.get(1), undefined);
	assert.deepEqual(store.get(2), { provider: "meta", modelId: "muse-ember-1.0" });
	// B3a flip: chatModels persist as per-key SQLite backend rows now, not in settings.json, so assert via a reopened backend.
	closeSharedChatStateBackend(dir);
	const reopened = new ChatModelSettings(dir);
	assert.equal(reopened.get(1), undefined, "the cleared chat's row is deleted from the backend");
	assert.deepEqual(reopened.get(2), { provider: "meta", modelId: "muse-ember-1.0" });
	closeSharedChatStateBackend(dir);
});

test("store: garbage entries read as no override", () => {
	const dir = tempDir("pdw-chatmodel-garbage-");
	writeSettingsFile(dir, {
		chatModels: {
			"1": "gpt-4.1",
			"2": { provider: "bogus", modelId: "gpt-4.1" },
			"3": { provider: "openai", modelId: "" },
			"4": { provider: "openai", modelId: 42 },
			"5": { provider: "openai" },
			"6": null,
			"7": { provider: "openai", modelId: "gpt-4.1" },
		},
	});
	const store = new ChatModelSettings(dir);
	for (const id of [1, 2, 3, 4, 5, 6]) assert.equal(store.get(id), undefined, `chat ${id}`);
	assert.deepEqual(store.get(7), { provider: "openai", modelId: "gpt-4.1" }, "a valid entry beside garbage still reads");
});

test("store: other settings.json keys are preserved across updates", () => {
	const dir = tempDir("pdw-chatmodel-keys-");
	writeSettingsFile(dir, { modelId: "big", contextLimit: 100000, thinking: { "9": { level: "low" } }, custom: 123 });
	const store = new ChatModelSettings(dir);
	store.update(1, { provider: "openai", modelId: "gpt-4.1" });
	store.update(1, null);
	const raw = readSettingsFile(dir);
	assert.equal(raw.modelId, "big");
	assert.equal(raw.contextLimit, 100000);
	assert.deepEqual(raw.thinking, { "9": { level: "low" } });
	assert.equal(raw.custom, 123);
});

// Fake catalog: `big` (200k window, anthropic) and `small` (50k window, openai), like workspace-config.test.ts.
const infos: Record<string, ModelInfo> = {
	big: { id: "big", name: "Big", contextWindow: 200000, provider: "anthropic" },
	small: { id: "small", name: "Small", contextWindow: 50000, provider: "openai" },
};
function lookup(modelId: string, provider?: string): ModelInfo | undefined {
	const info = infos[modelId];
	if (!info) return undefined;
	if (provider !== undefined && info.provider !== provider) return undefined;
	return info;
}
const base: ChatSettings = { provider: "anthropic", modelId: "big", thinkingLevel: "high", contextLimit: 100000, maxTurns: 50 };

test("withChatModel: no entry or a lookup miss returns the settings unchanged", () => {
	assert.equal(withChatModel(base, undefined, lookup), base, "no entry: same object back");
	const unknown: ChatModel = { provider: "anthropic", modelId: "nope" };
	assert.equal(withChatModel(base, unknown, lookup), base, "unknown model: same object back");
	const wrongProvider: ChatModel = { provider: "openai", modelId: "big" };
	assert.equal(withChatModel(base, wrongProvider, lookup), base, "model under a different provider: unchanged");
});

test("withChatModel: the chat's model wins and the context limit clamps to its window minus the answer room", () => {
	const out = withChatModel(base, { provider: "openai", modelId: "small" }, lookup);
	assert.deepEqual(out, { provider: "openai", modelId: "small", thinkingLevel: "high", contextLimit: 50000 - 4096, maxTurns: 50 });
});

test("withChatModel: an under-max context limit is kept as it is", () => {
	const low: ChatSettings = { ...base, contextLimit: 40000 };
	const out = withChatModel(low, { provider: "openai", modelId: "small" }, lookup);
	assert.deepEqual(out, { provider: "openai", modelId: "small", thinkingLevel: "high", contextLimit: 40000, maxTurns: 50 });
});

// Server wiring pins (source text, house style).
const server = readFileSync(join(import.meta.dirname, "..", "src", "server.ts"), "utf8");

test("server: workspaceReply passes false, so a sample chat's own model never pollutes the folder display", () => {
	const start = server.indexOf("async function workspaceReply");
	assert.ok(start >= 0, "workspaceReply exists");
	const segment = server.slice(start, server.indexOf("effective:", start));
	// F5-2 flip: reassigned fields are read as ctx.* only (no local snapshot alias).
	assert.ok(segment.includes('settingsFor(sample ?? "", ctx.settings, false)'), segment);
});

test("server: settingsFor defaults to including the chat model", () => {
	assert.ok(server.includes("includeChatModel = true"));
	assert.ok(server.includes("chatModels.get(Number(id))"));
});

test("server: both view sends report the effective model with its inherited default nested", () => {
	// Duplicated literal collapsed to single buildViewPayload (Arch C C2): the helper appears once, used by both sends.
	assert.equal(server.split("model: modelPayloadFor(conv.id, eff)").length - 1, 1, "the shared view builder (both sends) uses the helper");
	assert.ok(server.includes("default: { provider: providerOf(inherited), modelId: inherited.modelId }"));
	// F5-2 flip: modelPayloadFor reads ctx.settings directly (no local snapshot alias).
	assert.ok(server.includes("settingsFor(id, ctx.settings, false)"), "the helper's default excludes the chat model");
});

test("server: fork copies the chat model beside chatInstructions, before applyChat(fork)", () => {
	// PR2-2 flip: fork moved to src/ws/handlers-chat.ts (ctx/socket receivers); ordering invariant unchanged.
	const handlersChat = readFileSync(join(import.meta.dirname, "..", "src", "ws", "handlers-chat.ts"), "utf8");
	const copy = handlersChat.indexOf("chatModels.update(fork.id");
	assert.ok(copy >= 0, "fork copies the chat model");
	assert.ok(handlersChat.slice(0, copy).includes("chatModels.get(socket.active.id)"), "the copy reads the parent chat's entry");
	const applied = handlersChat.indexOf("await socket.applyChat(fork, fork.id);");
	assert.ok(applied > copy, "the copy lands before applyChat(fork)");
});

test("server: prune widens via chatState.forget(chatIds) so chatModels rows are deleted on delete (B5b)", () => {
	// F5-2 flip: pruneChatMapsFor moved to src/bootstrap.ts (ctx-parameterized export, last in file).
	const bootstrap = readFileSync(join(import.meta.dirname, "..", "src", "bootstrap.ts"), "utf8");
	const start = bootstrap.indexOf("function pruneChatMapsFor");
	assert.ok(start >= 0, "pruneChatMapsFor exists");
	const segment = bootstrap.slice(start);
	// B5b flip: pruneChatMapsFor now delegates to the widened forget(), which deletes
	// chatModels (and every other kind except the hiddenChats tombstone) via the backend.
	assert.match(segment, /chatState\.forget\(chatIds\)/, segment);
});
