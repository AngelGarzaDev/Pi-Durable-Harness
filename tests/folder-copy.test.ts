// BUG-20: forking a folderless chat copies the parent's private folder to the fork's private folder.
// Only plain single folder names under the root are accepted; the source must be a real directory.
import { test } from "node:test";
import assert from "node:assert/strict";
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { copyWorkspaceFolder } from "../runner/folder-copy.ts";

function root() {
	return realpathSync(mkdtempSync(join(tmpdir(), "pdw-foldercopy-")));
}

test("copies a tree, keeping symlinks as links", () => {
	const r = root();
	const src = join(r, "pdw-chat-1");
	mkdirSync(join(src, "sub"), { recursive: true });
	writeFileSync(join(src, "a.txt"), "hello");
	writeFileSync(join(src, "sub", "b.txt"), "world");
	const outside = join(r, "outside-target");
	mkdirSync(outside);
	writeFileSync(join(outside, "secret.txt"), "nope");
	symlinkSync(outside, join(src, "link"));
	assert.deepEqual(copyWorkspaceFolder(r, "pdw-chat-1", "pdw-chat-2"), { ok: true });
	assert.equal(readFileSync(join(r, "pdw-chat-2", "a.txt"), "utf8"), "hello");
	assert.equal(readFileSync(join(r, "pdw-chat-2", "sub", "b.txt"), "utf8"), "world");
	assert.equal(lstatSync(join(r, "pdw-chat-2", "link")).isSymbolicLink(), true, "an inner symlink is copied as a link, not followed");
});

test("a missing source is 404 and an existing destination is 409", () => {
	const r = root();
	mkdirSync(join(r, "pdw-chat-1"));
	assert.deepEqual(copyWorkspaceFolder(r, "pdw-chat-99", "pdw-chat-2"), { ok: false, status: 404, error: "Source folder not found." });
	assert.deepEqual(copyWorkspaceFolder(r, "pdw-chat-1", "pdw-chat-1"), { ok: false, status: 409, error: "Destination folder already exists." });
});

test("a symlinked source folder is refused, never followed", () => {
	const r = root();
	const real = join(r, "real-folder");
	mkdirSync(real);
	symlinkSync(real, join(r, "linksrc"));
	assert.deepEqual(copyWorkspaceFolder(r, "linksrc", "pdw-chat-2"), { ok: false, status: 400, error: "Source folder is not a real folder in the workspace." });
});

test("non-plain folder names are refused on either side", () => {
	const r = root();
	mkdirSync(join(r, "pdw-chat-1"));
	for (const bad of ["../evil", "a/b", "", "..", " pdw-chat-1", ".hidden", 42, null, undefined]) {
		assert.equal(copyWorkspaceFolder(r, bad, "pdw-chat-2").ok, false, `source ${String(bad)}`);
		assert.equal(copyWorkspaceFolder(r, "pdw-chat-1", bad).ok, false, `destination ${String(bad)}`);
	}
});
