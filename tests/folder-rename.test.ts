// Folder rename: the pure plan (which saved state follows to the new name) and the runner's filesystem rename
// (only a real folder to a free plain name; a symlink or an existing destination is refused, never merged).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, symlinkSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { planFolderRename } from "../src/folders/rename-plan.js";
import { renameWorkspaceFolder } from "../runner/folders/rename.js";

test("plan: chats repoint to the new name and every keyed setting follows", () => {
	const chatFolders = { "1": "notes", "2": "notes", "3": "other", "4": "" };
	const plan = planFolderRename({
		folder: "notes",
		newFolder: "journal",
		chatFolders,
		workspaceConfigs: { notes: { maxTurns: 3 }, other: { maxTurns: 9 } },
		folderPins: ["other", "notes"],
		grants: { notes: ["github_repo_token"], other: [] },
		voiceChats: { notes: "2", other: "3" },
		chatOrder: { notes: [2, 1], other: [3] },
	});
	assert.deepEqual(plan.chatIds, ["1", "2"]);
	assert.deepEqual(plan.chatFolders, { "1": "journal", "2": "journal", "3": "other", "4": "" });
	assert.deepEqual(plan.workspaceConfigs, { journal: { maxTurns: 3 }, other: { maxTurns: 9 } });
	assert.deepEqual(plan.folderPins, ["other", "journal"], "the pin keeps its place under the new name");
	assert.deepEqual(plan.grants, { journal: ["github_repo_token"], other: [] });
	assert.deepEqual(plan.voiceChats, { journal: "2", other: "3" });
	assert.deepEqual(plan.chatOrder, { journal: [2, 1], other: [3] }, "the manual chat order follows the rename (PLAN CHAT-REORDER)");
	// The inputs are not mutated.
	assert.deepEqual(chatFolders, { "1": "notes", "2": "notes", "3": "other", "4": "" });
});

test("plan: a folder with no saved settings gains none under the new name", () => {
	const plan = planFolderRename({
		folder: "notes",
		newFolder: "journal",
		chatFolders: { "1": "notes" },
		workspaceConfigs: {},
		folderPins: [],
		grants: {},
		voiceChats: {},
		chatOrder: {},
	});
	assert.deepEqual(plan.chatFolders, { "1": "journal" });
	assert.deepEqual(plan.workspaceConfigs, {});
	assert.deepEqual(plan.grants, {});
	assert.deepEqual(plan.voiceChats, {});
	assert.deepEqual(plan.chatOrder, {});
});

test("runner rename: moves the folder with its files; the old name is gone", () => {
	const root = mkdtempSync(join(tmpdir(), "pdw-foldren-"));
	mkdirSync(join(root, "notes", "sub"), { recursive: true });
	writeFileSync(join(root, "notes", "sub", "a.txt"), "hello");
	assert.deepEqual(renameWorkspaceFolder(root, "notes", "journal"), { ok: true });
	assert.equal(existsSync(join(root, "notes")), false);
	assert.equal(readFileSync(join(root, "journal", "sub", "a.txt"), "utf8"), "hello");
});

test("runner rename: refuses an existing destination (folder or file) and changes nothing", () => {
	const root = mkdtempSync(join(tmpdir(), "pdw-foldren-"));
	mkdirSync(join(root, "notes"));
	mkdirSync(join(root, "journal"));
	writeFileSync(join(root, "taken"), "x");
	assert.equal(renameWorkspaceFolder(root, "notes", "journal").ok, false);
	assert.equal(renameWorkspaceFolder(root, "notes", "taken").ok, false);
	assert.equal(existsSync(join(root, "notes")), true);
	assert.equal(existsSync(join(root, "journal")), true);
});

test("runner rename: refuses a missing source, a symlink source and bad or same names", () => {
	const root = mkdtempSync(join(tmpdir(), "pdw-foldren-"));
	const elsewhere = mkdtempSync(join(tmpdir(), "pdw-foldren-out-"));
	writeFileSync(join(elsewhere, "a.txt"), "keep");
	symlinkSync(elsewhere, join(root, "linky"));
	mkdirSync(join(root, "real"));
	writeFileSync(join(root, "afile"), "x");
	assert.equal(renameWorkspaceFolder(root, "ghost", "journal").ok, false, "missing source");
	assert.equal(renameWorkspaceFolder(root, "linky", "journal").ok, false, "symlink source refused, never followed");
	assert.equal(renameWorkspaceFolder(root, "afile", "journal").ok, false, "a file is not a folder");
	assert.equal(renameWorkspaceFolder(root, "real", "real").ok, false, "same name");
	for (const bad of ["", ".", "..", "../x", "a/b", "x..y", "-bad"]) {
		assert.equal(renameWorkspaceFolder(root, "real", bad).ok, false, String(bad));
		assert.equal(renameWorkspaceFolder(root, bad, "journal").ok, false, String(bad));
	}
	assert.equal(renameWorkspaceFolder(root, "real", 5).ok, false);
	assert.equal(existsSync(join(root, "real")), true);
	assert.equal(existsSync(join(root, "linky")), true, "the symlink itself is left alone");
	assert.equal(readFileSync(join(elsewhere, "a.txt"), "utf8"), "keep");
});
