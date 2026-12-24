// Manual chat order storage (src/folders/chat-order.ts, PLAN CHAT-REORDER): the per-folder root-id lists
// beside folder-pins.json. Cleaner mirrors cleanPins: only real folder names, positive integer ids,
// deduped in order, empty lists dropped.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cleanChatOrder, loadChatOrder, saveChatOrder } from "../src/folders/chat-order.js";

test("storage: a missing or corrupt file loads as no manual order", () => {
	const dir = mkdtempSync(join(tmpdir(), "chat-order-"));
	assert.deepEqual(loadChatOrder(dir), {});
	writeFileSync(join(dir, "chat-order.json"), "{not json");
	assert.deepEqual(loadChatOrder(dir), {});
	writeFileSync(join(dir, "chat-order.json"), "[1,2]");
	assert.deepEqual(loadChatOrder(dir), {}, "a non-object file loads as empty");
});

test("storage: save and load keep the per-folder order", () => {
	const dir = mkdtempSync(join(tmpdir(), "chat-order-"));
	saveChatOrder(dir, { work: [3, 1, 2], notes: [4] });
	assert.deepEqual(loadChatOrder(dir), { work: [3, 1, 2], notes: [4] });
	assert.equal(readFileSync(join(dir, "chat-order.json"), "utf8").includes('"work"'), true);
});

test("cleanChatOrder drops bad folder names, non-arrays, bad ids, duplicates and empty lists", () => {
	assert.deepEqual(
		cleanChatOrder({ work: [3, 1, 3, 0, -2, 1.5, "2", 2], notes: [], "": [1], "../x": [1], "a/b": [1], other: "nope", "chat-9": [9] }),
		{ work: [3, 1, 2], "chat-9": [9] },
	);
	assert.deepEqual(cleanChatOrder("nope"), {});
	assert.deepEqual(cleanChatOrder(null), {});
	assert.deepEqual(cleanChatOrder([1, 2]), {});
});
