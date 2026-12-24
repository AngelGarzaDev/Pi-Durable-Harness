import { test } from "node:test";
import assert from "node:assert/strict";
import { orderChats, CHAT_PREVIEW_COUNT, visibleChatPairs } from "../public/chat-order.js";

test("root chats are newest first, by id", () => {
	const out = orderChats([{ id: 3, title: "c" }, { id: 1, title: "a" }, { id: 2, title: "b" }]);
	assert.deepEqual(out.map(([c]) => c.id), [3, 2, 1]);
	assert.ok(out.every(([, child]) => !child));
});

test("a fork sits right under its parent, newest first", () => {
	const out = orderChats([
		{ id: 1, title: "root" },
		{ id: 4, title: "fork of 2", parentId: 2 },
		{ id: 2, title: "second" },
		{ id: 3, title: "fork of 1", parentId: 1 },
		{ id: 5, title: "later" },
	]);
	assert.deepEqual(out.map(([c, child]) => [c.id, child]), [[5, false], [2, false], [4, true], [1, false], [3, true]]);
});

test("a fork whose parent is missing is listed as a root", () => {
	const out = orderChats([{ id: 7, title: "orphan", parentId: 99 }]);
	assert.deepEqual(out.map(([c, child]) => [c.id, child]), [[7, false]]);
});

test("the main chat sorts last among its siblings when mainId is given", () => {
	// Main normally holds the smallest id (already last); pin the rule with the main id newest here.
	const out = orderChats([{ id: 1, title: "a" }, { id: 9, title: "Main chat" }, { id: 3, title: "b" }], 9);
	assert.deepEqual(out.map(([c]) => c.id), [3, 1, 9]);
	// Without mainId the order is unchanged (newest first).
	assert.deepEqual(orderChats([{ id: 1, title: "a" }, { id: 9, title: "Main chat" }]).map(([c]) => c.id), [9, 1]);
});

test("groupByFolder passes mainId through: main last in the no-folder group", () => {
	const groups = groupByFolder([
		{ id: 5, title: "Main chat", folder: "" },
		{ id: 1, title: "a", folder: "" },
		{ id: 3, title: "b", folder: "" },
	], 5);
	assert.deepEqual(groups[0].chats.map(([c]) => c.id), [3, 1, 5]);
});

import { groupByFolder } from "../public/chat-order.js";

test("sidebar groups: one group per folder, newest folder first, no-folder chats last", () => {
	const groups = groupByFolder([
		{ id: 1, title: "a", folder: "" },
		{ id: 2, title: "b", folder: "notes" },
		{ id: 3, title: "c", folder: "" },
		{ id: 4, title: "d", folder: "work" },
		{ id: 5, title: "e", folder: "notes" },
	]);
	assert.deepEqual(groups.map((g) => g.folder), ["notes", "work", ""]); // notes holds chat 5, the newest
	assert.deepEqual(groups[0].chats.map(([c]) => c.id), [5, 2]);
	assert.deepEqual(groups[1].chats.map(([c]) => c.id), [4]);
	assert.deepEqual(groups[2].chats.map(([c]) => c.id), [3, 1]);
});

test("sidebar groups: a fork stays in its parent's folder, under the parent", () => {
	const groups = groupByFolder([
		{ id: 7, title: "root", folder: "notes" },
		{ id: 8, title: "fork", folder: "notes", parentId: 7 },
	]);
	assert.equal(groups.length, 1);
	assert.deepEqual(groups[0].chats.map(([c, child]) => [c.id, child]), [[7, false], [8, true]]);
});

test("sidebar groups: no chats gives no groups", () => {
	assert.deepEqual(groupByFolder([]), []);
});

// Long lists: only the first CHAT_PREVIEW_COUNT chats show until expanded; the open chat always shows.
const pairs = (n) => Array.from({ length: n }, (_, i) => [{ id: n - i, title: "c" + (n - i) }, false]);

// Owner asked for one fewer preview chat again: CHAT_PREVIEW_COUNT is now 3 (was 4; before that 5).
test("the preview count is one fewer than before", () => {
	assert.equal(CHAT_PREVIEW_COUNT, 3);
});

test("a short list shows everything", () => {
	// Boundary is now 3 (was 4): a 3-chat list still shows everything.
	const { pairs: vis, hidden } = visibleChatPairs(pairs(3), 1, false);
	assert.equal(vis.length, 3);
	assert.equal(hidden, 0);
});

test("the first chat past the preview count hides exactly one", () => {
	// New boundary for the reduced count: 4 chats show the first 3, hiding 1.
	const { pairs: vis, hidden } = visibleChatPairs(pairs(4), 4, false);
	assert.deepEqual(vis.map(([c]) => c.id), [4, 3, 2]);
	assert.equal(hidden, 1);
});

test("a long list hides the excess until expanded", () => {
	const { pairs: vis, hidden } = visibleChatPairs(pairs(9), 9, false);
	assert.deepEqual(vis.map(([c]) => c.id), [9, 8, 7]);
	assert.equal(hidden, 6);
	const all = visibleChatPairs(pairs(9), 9, true);
	assert.equal(all.pairs.length, 9);
	assert.equal(all.hidden, 0);
});

test("the open chat stays visible beyond the first few", () => {
	const { pairs: vis, hidden } = visibleChatPairs(pairs(9), 2, false);
	assert.deepEqual(vis.map(([c]) => c.id), [9, 8, 7, 2]);
	assert.equal(hidden, 5);
});
test("manual order: listed roots keep the saved order, forks still follow their parent", () => {
	const out = orderChats([
		{ id: 1, title: "a" },
		{ id: 4, title: "fork of 1", parentId: 1 },
		{ id: 2, title: "b" },
		{ id: 5, title: "fork of 2", parentId: 2 },
		{ id: 3, title: "c" },
	], undefined, [3, 1, 2]);
	assert.deepEqual(out.map(([c, child]) => [c.id, child]), [[3, false], [1, false], [4, true], [2, false], [5, true]]);
});

test("manual order: a root not in the saved list (a new chat) goes first, newest first", () => {
	const out = orderChats([{ id: 1, title: "a" }, { id: 2, title: "b" }, { id: 9, title: "new" }, { id: 7, title: "newer" }], undefined, [2, 1]);
	assert.deepEqual(out.map(([c]) => c.id), [9, 7, 2, 1]);
});

test("manual order: the main chat stays last even when the saved list names it first", () => {
	const out = orderChats([{ id: 1, title: "a" }, { id: 9, title: "Main chat" }, { id: 3, title: "b" }], 9, [9, 3, 1]);
	assert.deepEqual(out.map(([c]) => c.id), [3, 1, 9]);
});

test("manual order: an empty list is exactly the default order", () => {
	const chats = [{ id: 1, title: "a" }, { id: 9, title: "Main chat" }, { id: 3, title: "b" }];
	assert.deepEqual(orderChats(chats, 9, []), orderChats(chats, 9));
	assert.deepEqual(orderChats(chats, 9, undefined), orderChats(chats, 9));
});

test("manual order: groupByFolder applies each folder's own saved list", () => {
	const groups = groupByFolder([
		{ id: 1, title: "a", folder: "notes" },
		{ id: 2, title: "b", folder: "notes" },
		{ id: 4, title: "d", folder: "work" },
		{ id: 5, title: "e", folder: "work" },
	], undefined, { notes: [1, 2] });
	const byFolder = new Map(groups.map((g) => [g.folder, g.chats.map(([c]) => c.id)]));
	assert.deepEqual(byFolder.get("notes"), [1, 2], "notes follows the saved order, not newest-first");
	assert.deepEqual(byFolder.get("work"), [5, 4], "work has no saved order and stays newest-first");
});
