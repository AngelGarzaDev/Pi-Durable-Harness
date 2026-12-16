import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadHiddenChats, saveHiddenChats, nextVisibleChat } from "../src/chats/hidden-chats.ts";
import { closeSharedChatStateBackend, sharedChatStateBackend } from "../src/chats/chat-state-shared.ts";

function tempDir(): string {
	return mkdtempSync(join(tmpdir(), "pdw-hidden-"));
}

test("hidden chats are empty when nothing is saved", () => {
	const dir = tempDir();
	try {
		assert.equal(loadHiddenChats(dir).size, 0);
	} finally {
		closeSharedChatStateBackend(dir);
	}
});

test("hidden chats round-trip through the chat-state backend", () => {
	// B4a flip: hidden chats persist as SQLite backend rows now, not in hidden-chats.json, so round-trip via an explicit backend closed in finally.
	const dir = tempDir();
	try {
		const backend = sharedChatStateBackend(dir);
		saveHiddenChats(dir, new Set(["5", "2"]), backend);
		assert.deepEqual([...loadHiddenChats(dir, backend)].sort(), ["2", "5"]);
	} finally {
		closeSharedChatStateBackend(dir);
	}
});

test("a damaged or non-list hidden-chats.json loads as empty, and bad entries are dropped", () => {
	// B4a flip: the backend seals the kind at first load/migration, so each legacy shape gets a fresh temp
	// dir seeded before its first load (reusing one dir could no longer re-read a rewritten file).
	const shapes: [string, string[]][] = [
		["{not json", []],
		[JSON.stringify({ a: 1 }), []],
		[JSON.stringify(["3", "x", 4, "../etc"]), ["3"]],
	];
	for (const [content, expected] of shapes) {
		const dir = tempDir();
		writeFileSync(join(dir, "hidden-chats.json"), content);
		try {
			assert.deepEqual([...loadHiddenChats(dir)], expected);
		} finally {
			closeSharedChatStateBackend(dir);
		}
	}
});

test("nextVisibleChat picks the first other visible chat, or none", () => {
	assert.equal(nextVisibleChat(["1", "2", "3"], "2"), "1");
	assert.equal(nextVisibleChat(["2", "3"], "2"), "3");
	assert.equal(nextVisibleChat(["2"], "2"), undefined);
	assert.equal(nextVisibleChat([], "2"), undefined);
});
