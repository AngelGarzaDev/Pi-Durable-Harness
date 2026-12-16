import { test } from "node:test";
import assert from "node:assert/strict";
import { ConversationIndex } from "../src/chats/conversation-index.ts";

test("fillFromRecords sorts numerically ascending, not lexicographically", () => {
	const index = new ConversationIndex();
	index.fillFromRecords([
		{ id: 100, parentId: null, taskOwned: false },
		{ id: 2, parentId: null, taskOwned: false },
		{ id: 10, parentId: 2, taskOwned: false },
	]);
	assert.deepEqual(index.ids(), [2, 10, 100]);
	assert.deepEqual(index.all()[1], { id: 10, parentId: 2, taskOwned: false });
});

test("fillFromRecords translates harness ConversationRecord fields (parent.conversationId, owner)", () => {
	const index = new ConversationIndex();
	index.fillFromRecords([
		{ id: 1 },
		{ id: 2, parent: { conversationId: 1 } },
		{ id: 3, owner: { conversationId: 1, taskId: 9 } },
	]);
	assert.deepEqual(index.all(), [
		{ id: 1, parentId: null, taskOwned: false },
		{ id: 2, parentId: 1, taskOwned: false },
		{ id: 3, parentId: null, taskOwned: true },
	]);
});

test("fillFromRecords replaces contents and dedupes by id (later wins)", () => {
	const index = new ConversationIndex();
	index.fillFromRecords([{ id: 1, parentId: null, taskOwned: false }]);
	index.fillFromRecords([
		{ id: 5, parentId: null, taskOwned: false },
		{ id: 5, parentId: 4, taskOwned: true },
	]);
	assert.equal(index.size(), 1);
	assert.deepEqual(index.get(5), { id: 5, parentId: 4, taskOwned: true });
	assert.equal(index.has(1), false);
});

test("add is idempotent: re-adding updates fields without duplicating", () => {
	const index = new ConversationIndex();
	index.add({ id: 7, parentId: null, taskOwned: false });
	index.add({ id: 7, parentId: 3, taskOwned: true });
	index.add({ id: 7, parentId: 3, taskOwned: true });
	assert.equal(index.size(), 1);
	assert.deepEqual(index.get(7), { id: 7, parentId: 3, taskOwned: true });
});

test("remove/tombstone blocks a late add from resurrecting the id", () => {
	const index = new ConversationIndex();
	index.fillFromRecords([{ id: 1, parentId: null, taskOwned: false }, { id: 2, parentId: null, taskOwned: false }]);
	index.remove(1);
	index.add({ id: 1, parentId: null, taskOwned: false });
	assert.equal(index.has(1), false);
	index.tombstone(2);
	index.add({ id: 2, parentId: null, taskOwned: false });
	assert.deepEqual(index.ids(), []);
	assert.equal(index.size(), 0);
});

test("fillFromRecords clears tombstones (a fresh scan after restart is authoritative)", () => {
	const index = new ConversationIndex();
	index.add({ id: 4, parentId: null, taskOwned: false });
	index.tombstone(4);
	index.fillFromRecords([{ id: 4, parentId: null, taskOwned: false }]);
	assert.deepEqual(index.ids(), [4]);
	index.add({ id: 4, parentId: 1, taskOwned: false });
	assert.deepEqual(index.get(4), { id: 4, parentId: 1, taskOwned: false });
});

test("all() returns copies sorted ascending; mutating the result cannot corrupt the index", () => {
	const index = new ConversationIndex();
	index.fillFromRecords([
		{ id: 3, parentId: null, taskOwned: false },
		{ id: 1, parentId: null, taskOwned: false },
	]);
	const all = index.all();
	assert.deepEqual(all.map((r) => r.id), [1, 3]);
	(all[0] as { id: number }).id = 999;
	all.pop();
	assert.deepEqual(index.ids(), [1, 3]);
});

test("an empty index has no records", () => {
	const index = new ConversationIndex();
	assert.equal(index.size(), 0);
	assert.deepEqual(index.all(), []);
	assert.equal(index.get(42), undefined);
});
