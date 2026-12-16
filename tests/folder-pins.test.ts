// Pinned folders: storage (src/folders/folder-pins.ts) and the sidebar ordering helpers (public/folder-pins.js).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cleanPins, loadFolderPins, MAX_PINNED, pinnedMove, pinnedSet, saveFolderPins } from "../src/folders/folder-pins.js";
import { movePinned, orderFolderGroups, setPinned } from "../public/folder-pins.js";
import { groupByFolder } from "../public/chat-order.js";

test("storage: a missing or corrupt file loads as no pins", () => {
	const dir = mkdtempSync(join(tmpdir(), "pins-"));
	assert.deepEqual(loadFolderPins(dir), []);
	writeFileSync(join(dir, "folder-pins.json"), "{not json");
	assert.deepEqual(loadFolderPins(dir), []);
});

test("storage: save and load keep the order", () => {
	const dir = mkdtempSync(join(tmpdir(), "pins-"));
	saveFolderPins(dir, ["work", "notes", "home"]);
	assert.deepEqual(loadFolderPins(dir), ["work", "notes", "home"]);
	assert.equal(readFileSync(join(dir, "folder-pins.json"), "utf8").includes("work"), true);
});

test("cleanPins drops bad names, duplicates and anything over the limit", () => {
	assert.deepEqual(cleanPins(["a", "a", "../x", "", 3, "ok-1.2"]), ["a", "ok-1.2"]);
	assert.deepEqual(cleanPins("nope"), []);
	const many = Array.from({ length: MAX_PINNED + 5 }, (_, i) => "f" + i);
	assert.equal(cleanPins(many).length, MAX_PINNED);
});

test("pinnedSet appends on pin, removes on unpin, never duplicates", () => {
	assert.deepEqual(pinnedSet(["a", "b"], "c", true), ["a", "b", "c"]);
	assert.deepEqual(pinnedSet(["a", "b"], "a", true), ["b", "a"], "pinning again moves it to the end");
	assert.deepEqual(pinnedSet(["a", "b"], "a", false), ["b"]);
});

test("pinnedMove swaps with the neighbour and stops at the ends", () => {
	assert.deepEqual(pinnedMove(["a", "b", "c"], "b", -1), ["b", "a", "c"]);
	assert.deepEqual(pinnedMove(["a", "b", "c"], "b", 1), ["a", "c", "b"]);
	assert.deepEqual(pinnedMove(["a", "b", "c"], "a", -1), ["a", "b", "c"], "top stays top");
	assert.deepEqual(pinnedMove(["a", "b", "c"], "c", 1), ["a", "b", "c"], "bottom stays bottom");
	assert.deepEqual(pinnedMove(["a"], "zz", 1), ["a"], "unknown folder is a no-op");
});

test("browser helpers match the server helpers", () => {
	assert.deepEqual(setPinned(["a"], "b", true), pinnedSet(["a"], "b", true));
	assert.deepEqual(movePinned(["a", "b"], "b", -1), pinnedMove(["a", "b"], "b", -1));
});

test("sidebar: pinned folders come first in pin order, the rest keep newest-first, no-folder last", () => {
	const groups = groupByFolder([
		{ id: 1, title: "a", folder: "" },
		{ id: 2, title: "b", folder: "notes" },
		{ id: 3, title: "c", folder: "work" },
		{ id: 4, title: "d", folder: "home" },
	]);
	// Natural order: home (id 4), work (3), notes (2), then no folder.
	const out = orderFolderGroups(groups, ["notes", "work"]).map((g) => g.folder);
	assert.deepEqual(out, ["notes", "work", "home", ""]);
});

test("sidebar: a pin for a folder with no chats is ignored (not shown as empty)", () => {
	const groups = groupByFolder([{ id: 1, title: "a", folder: "notes" }]);
	assert.deepEqual(orderFolderGroups(groups, ["gone", "notes"]).map((g) => g.folder), ["notes"]);
});

test("sidebar: the no-folder group can never be pinned", () => {
	const groups = groupByFolder([{ id: 1, title: "a", folder: "" }, { id: 2, title: "b", folder: "x" }]);
	assert.deepEqual(orderFolderGroups(groups, ["", "x"]).map((g) => g.folder), ["x", ""]);
});

test("unfiled folders (chat-<id>) can be pinned: names survive storage and pin to the top", () => {
	// Simplification Phase 3: a folderless chat's folder is chat-<id>, labelled "Unfiled".
	// The pin list stores real names, so an unfiled group pins like any folder.
	assert.deepEqual(cleanPins(["chat-12", "work"]), ["chat-12", "work"]);
	assert.deepEqual(setPinned([], "chat-12", true), ["chat-12"]);
	assert.deepEqual(movePinned(["chat-12", "work"], "chat-12", 1), ["work", "chat-12"]);
	const groups = groupByFolder([
		{ id: 1, title: "a", folder: "work" },
		{ id: 12, title: "b", folder: "chat-12" },
		{ id: 3, title: "c", folder: "notes" },
	]);
	assert.deepEqual(orderFolderGroups(groups, ["chat-12"]).map((g) => g.folder), ["chat-12", "notes", "work"], "pinned unfiled first; the rest keep newest-first order");
});
