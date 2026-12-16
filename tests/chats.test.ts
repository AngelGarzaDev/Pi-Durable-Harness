import { test } from "node:test";
import assert from "node:assert/strict";
import { titleFrom, saveTitles, loadTitles } from "../src/chats/chats.ts";
import { closeSharedChatStateBackend, sharedChatStateBackend } from "../src/chats/chat-state-shared.ts";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("titleFrom collapses whitespace and cuts long text to 60 characters", () => {
	assert.equal(titleFrom("  hello \n\n  world "), "hello world");
	const long = titleFrom("x".repeat(100));
	assert.equal(long.length, 60);
	assert.ok(long.endsWith("..."));
});

test("titles round-trip through the chat-state backend", () => {
	// B4a flip: titles persist as SQLite backend rows now, not in chats.json, so round-trip via an explicit backend closed in finally.
	const dir = mkdtempSync(join(tmpdir(), "pdw-chats-"));
	try {
		const backend = sharedChatStateBackend(dir);
		assert.deepEqual(loadTitles(dir, backend), {});
		saveTitles(dir, { "1": "Main chat" }, backend);
		assert.deepEqual(loadTitles(dir, backend), { "1": "Main chat" });
	} finally {
		closeSharedChatStateBackend(dir);
	}
});
