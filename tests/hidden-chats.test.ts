import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadHiddenChats, saveHiddenChats, nextVisibleChat } from "../src/hidden-chats.ts";

function tempDir(): string {
	return mkdtempSync(join(tmpdir(), "pdw-hidden-"));
}

test("hidden chats are empty when nothing is saved", () => {
	assert.equal(loadHiddenChats(tempDir()).size, 0);
});

test("hidden chats round-trip through hidden-chats.json", () => {
	const dir = tempDir();
	saveHiddenChats(dir, new Set(["5", "2"]));
	assert.deepEqual([...loadHiddenChats(dir)].sort(), ["2", "5"]);
});

test("a damaged or non-list hidden-chats.json loads as empty, and bad entries are dropped", () => {
	const dir = tempDir();
	writeFileSync(join(dir, "hidden-chats.json"), "{not json");
	assert.equal(loadHiddenChats(dir).size, 0);
	writeFileSync(join(dir, "hidden-chats.json"), JSON.stringify({ a: 1 }));
	assert.equal(loadHiddenChats(dir).size, 0);
	writeFileSync(join(dir, "hidden-chats.json"), JSON.stringify(["3", "x", 4, "../etc"]));
	assert.deepEqual([...loadHiddenChats(dir)], ["3"]);
});

test("nextVisibleChat picks the first other visible chat, or none", () => {
	assert.equal(nextVisibleChat(["1", "2", "3"], "2"), "1");
	assert.equal(nextVisibleChat(["2", "3"], "2"), "3");
	assert.equal(nextVisibleChat(["2"], "2"), undefined);
	assert.equal(nextVisibleChat([], "2"), undefined);
});
