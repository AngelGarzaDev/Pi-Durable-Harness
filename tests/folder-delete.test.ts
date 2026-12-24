// Folder deletion: the pure plan (which chats hide, which saved state drops) and the runner's filesystem delete
// (only a plain folder directly under the root; a symlink is removed as a link, never followed).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, symlinkSync, writeFileSync, existsSync, lstatSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chatsInFolder, planFolderDelete } from "../src/folders/delete-plan.js";
import { deleteWorkspaceFolder } from "../runner/folders/delete.js";

test("plan: chats in the folder are listed, other folders are untouched", () => {
	const chatFolders = { "1": "notes", "2": "notes", "3": "other", "4": "" };
	assert.deepEqual(chatsInFolder(chatFolders, "notes"), ["1", "2"]);
	const plan = planFolderDelete({
		folder: "notes",
		chatFolders,
		workspaceConfigs: { notes: { maxTurns: 3 }, other: { maxTurns: 9 } },
		folderPins: ["notes", "other"],
		grants: { notes: ["github_repo_token"], other: [] },
		voiceChats: { notes: "2", other: "3" },
		chatOrder: { notes: [2, 1], other: [3] },
	});
	assert.deepEqual(plan.chatIds, ["1", "2"]);
	assert.deepEqual(plan.chatFolders, { "3": "other", "4": "" });
	assert.deepEqual(plan.workspaceConfigs, { other: { maxTurns: 9 } });
	assert.deepEqual(plan.folderPins, ["other"]);
	assert.deepEqual(plan.grants, { other: [] });
	assert.deepEqual(plan.voiceChats, { other: "3" });
	assert.deepEqual(plan.chatOrder, { other: [3] }, "the deleted folder's manual chat order is dropped (PLAN CHAT-REORDER)");
	// The inputs are not mutated.
	assert.deepEqual(chatFolders, { "1": "notes", "2": "notes", "3": "other", "4": "" });
});

test("runner delete: removes a folder and everything in it; missing is ok", () => {
	const root = mkdtempSync(join(tmpdir(), "pdw-foldel-"));
	mkdirSync(join(root, "notes", "sub"), { recursive: true });
	writeFileSync(join(root, "notes", "sub", "a.txt"), "x");
	assert.deepEqual(deleteWorkspaceFolder(root, "notes"), { ok: true });
	assert.equal(existsSync(join(root, "notes")), false);
	assert.deepEqual(deleteWorkspaceFolder(root, "notes"), { ok: true });
});

test("runner delete: refuses bad names and never touches the root or outside", () => {
	const root = mkdtempSync(join(tmpdir(), "pdw-foldel-"));
	mkdirSync(join(root, "keep"));
	for (const bad of ["", ".", "..", "../x", "a/b", "x..y", "-bad", 5, undefined]) {
		const r = deleteWorkspaceFolder(root, bad);
		assert.equal(r.ok, false, String(bad));
	}
	assert.equal(existsSync(join(root, "keep")), true);
	assert.equal(existsSync(root), true);
});

test("runner delete: a symlink at the target is removed as a link, its target is kept", () => {
	const root = mkdtempSync(join(tmpdir(), "pdw-foldel-"));
	const outside = mkdtempSync(join(tmpdir(), "pdw-outside-"));
	writeFileSync(join(outside, "precious.txt"), "keep");
	symlinkSync(outside, join(root, "linky"));
	assert.deepEqual(deleteWorkspaceFolder(root, "linky"), { ok: true });
	assert.equal(existsSync(join(root, "linky")), false);
	assert.equal(existsSync(join(outside, "precious.txt")), true);
});

test("runner delete: a plain file at the target is removed", () => {
	const root = mkdtempSync(join(tmpdir(), "pdw-foldel-"));
	writeFileSync(join(root, "afile"), "x");
	assert.deepEqual(deleteWorkspaceFolder(root, "afile"), { ok: true });
	assert.equal(lstatSync(join(root, "afile"), { throwIfNoEntry: false }), undefined);
});
