import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadChatActivity, pruneChatActivity, removeChatActivity, saveChatActivity, stampChatActivity } from "../src/chats/chat-activity.ts";
import { closeSharedChatStateBackend, sharedChatStateBackend } from "../src/chats/chat-state-shared.ts";

test("chat activity round-trips through DATA_DIR/chat-activity.json (Card 4D)", () => {
	const dir = mkdtempSync(join(tmpdir(), "pdw-chat-activity-"));
	const nested = join(dir, "a", "b");
	try {
		const backend = sharedChatStateBackend(dir);
		assert.deepEqual(loadChatActivity(dir, backend), {}, "missing file loads as {}");
		saveChatActivity(dir, { "2": 1234, "7": 9999 }, backend);
		// B4b flip: the file-content assert on chat-activity.json is replaced by a backend
		// loadKind assert (plus the fresh public load below) — activity now persists in SQLite.
		assert.deepEqual(backend.loadKind("chatActivity"), new Map<string, unknown>([["2", 1234], ["7", 9999]]), "activity persists as chatActivity backend rows");
		assert.deepEqual(loadChatActivity(dir, backend), { "2": 1234, "7": 9999 });
	} finally {
		closeSharedChatStateBackend(dir);
	}
	// Saving into a nested missing dir creates it (the backend open mkdirs for its DB file).
	try {
		const nestedBackend = sharedChatStateBackend(nested);
		assert.deepEqual(loadChatActivity(nested, nestedBackend), {});
		saveChatActivity(nested, { "1": 5 }, nestedBackend);
		assert.deepEqual(loadChatActivity(nested, nestedBackend), { "1": 5 });
	} finally {
		closeSharedChatStateBackend(nested);
	}
});

test("a corrupt or odd-shaped activity file loads as {} / keeps only finite numbers", () => {
	// B4b flip: each shape gets a fresh dir — the first load seals that dir's migration, so
	// reusing one dir would serve the sealed backend instead of re-reading the rewritten file.
	const shapes: Array<[string, Record<string, number>]> = [
		["{not json", {}],
		[JSON.stringify(["1", "2"]), {}],
		[JSON.stringify({ "1": 42, "2": "later", "3": null, "4": 1.5 }), { "1": 42, "4": 1.5 }],
	];
	for (const [content, expected] of shapes) {
		const dir = mkdtempSync(join(tmpdir(), "pdw-chat-activity-corrupt-"));
		writeFileSync(join(dir, "chat-activity.json"), content);
		try {
			assert.deepEqual(loadChatActivity(dir), expected);
		} finally {
			closeSharedChatStateBackend(dir);
		}
	}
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
