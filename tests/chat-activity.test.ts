import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadChatActivity, pruneChatActivity, removeChatActivity, saveChatActivity, stampChatActivity } from "../src/chat-activity.ts";

test("chat activity round-trips through DATA_DIR/chat-activity.json (Card 4D)", () => {
	const dir = mkdtempSync(join(tmpdir(), "pdw-chat-activity-"));
	assert.deepEqual(loadChatActivity(dir), {}, "missing file loads as {}");
	saveChatActivity(dir, { "2": 1234, "7": 9999 });
	assert.deepEqual(JSON.parse(readFileSync(join(dir, "chat-activity.json"), "utf8")), { "2": 1234, "7": 9999 });
	assert.deepEqual(loadChatActivity(dir), { "2": 1234, "7": 9999 });
	// Saving into a nested missing dir creates it (mkdir recursive, like folder-pins).
	const nested = join(dir, "a", "b");
	assert.deepEqual(loadChatActivity(nested), {});
	saveChatActivity(nested, { "1": 5 });
	assert.deepEqual(loadChatActivity(nested), { "1": 5 });
});

test("a corrupt or odd-shaped activity file loads as {} / keeps only finite numbers", () => {
	const dir = mkdtempSync(join(tmpdir(), "pdw-chat-activity-corrupt-"));
	writeFileSync(join(dir, "chat-activity.json"), "{not json");
	assert.deepEqual(loadChatActivity(dir), {});
	writeFileSync(join(dir, "chat-activity.json"), JSON.stringify(["1", "2"]));
	assert.deepEqual(loadChatActivity(dir), {});
	writeFileSync(join(dir, "chat-activity.json"), JSON.stringify({ "1": 42, "2": "later", "3": null, "4": 1.5 }));
	assert.deepEqual(loadChatActivity(dir), { "1": 42, "4": 1.5 });
});

test("removeChatActivity drops only the given ids, in place, and reports whether it changed (bug H)", () => {
	const map: Record<string, number> = { "2": 100, "7": 200, "9": 300 };
	assert.equal(removeChatActivity(map, new Set(["7"])), true);
	assert.deepEqual(map, { "2": 100, "9": 300 }, "only the deleted chat's entry goes; live chats keep theirs");
	assert.equal(removeChatActivity(map, [2]), true, "numeric ids are stringified like stampChatActivity");
	assert.deepEqual(map, { "9": 300 });
	assert.equal(removeChatActivity(map, new Set(["999"])), false, "no unknown id removed -> not changed");
	assert.equal(removeChatActivity(map, []), false);
	assert.deepEqual(map, { "9": 300 });
});

test("pruneChatActivity drops unknown ids, keeps known ones, and reports whether it changed (bug H)", () => {
	const map: Record<string, number> = { "2": 100, "7": 200, "9": 300 };
	assert.equal(pruneChatActivity(map, new Set(["2", "9"])), true);
	assert.deepEqual(map, { "2": 100, "9": 300 }, "the unknown id is dropped, known ids kept");
	assert.equal(pruneChatActivity(map, new Set(["2", "9", "12"])), false, "everything left is known -> not changed");
	assert.deepEqual(map, { "2": 100, "9": 300 });
	assert.equal(pruneChatActivity(map, new Set<string>()), true, "empty known set drops every entry");
	assert.deepEqual(map, {});
});

test("stampChatActivity sets the id with the injectable clock (Card 4D)", () => {
	const map: Record<string, number> = {};
	stampChatActivity(map, 7, 1000);
	stampChatActivity(map, "9", 2000);
	stampChatActivity(map, 7, 3000);
	assert.deepEqual(map, { "7": 3000, "9": 2000 });
});
