// Runner staging (runner/staging.ts) on a real temporary workspace: commit moves a folder, clashes get -2,
// discard is idempotent, and the sweep removes only old staging folders.
import { test } from "node:test";
import assert from "node:assert/strict";
import { lutimesSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, symlinkSync, utimesSync, writeFileSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { commitStaged, discardStaged, sweepStaging, sweepUploadTemps, UPLOAD_TMP_MAX_AGE_MS } from "../runner/staging.ts";

const ID_A = "a".repeat(32);
const ID_B = "b".repeat(32);

function workspace(): string {
	return realpathSync(mkdtempSync(join(tmpdir(), "pdw-stage-")));
}
function stage(root: string, folder: string, id: string, top: string, files: Record<string, string>): string {
	const top_ = join(root, folder, ".staging", id, top);
	for (const [rel, text] of Object.entries(files)) {
		const full = join(top_, rel);
		mkdirSync(join(full, ".."), { recursive: true });
		writeFileSync(full, text);
	}
	return top_;
}

test("commitStaged moves the staged folder into place and removes the id folder", () => {
	const root = workspace();
	const staged = stage(root, "proj", ID_A, "photos", { "a.txt": "one", "2026/b.txt": "two" });
	const r = commitStaged(root, staged, join(root, "proj"), "photos");
	assert.ok(r.ok);
	assert.equal(r.ok && r.name, "photos");
	assert.equal(readFileSync(join(root, "proj", "photos", "2026", "b.txt"), "utf8"), "two");
	assert.equal(existsSync(join(root, "proj", ".staging", ID_A)), false);
});

test("a taken folder name gets -2, then -3, and nothing is merged", () => {
	const root = workspace();
	mkdirSync(join(root, "proj", "photos"), { recursive: true });
	writeFileSync(join(root, "proj", "photos", "keep.txt"), "old");
	const staged = stage(root, "proj", ID_A, "photos", { "new.txt": "new" });
	const r = commitStaged(root, staged, join(root, "proj"), "photos");
	assert.ok(r.ok && r.name === "photos-2");
	assert.equal(readFileSync(join(root, "proj", "photos", "keep.txt"), "utf8"), "old");
	assert.equal(readFileSync(join(root, "proj", "photos-2", "new.txt"), "utf8"), "new");
});

test("commitStaged refuses paths that are not a staged folder", () => {
	const root = workspace();
	const staged = stage(root, "proj", ID_A, "photos", { "a.txt": "x" });
	assert.equal(commitStaged(root, staged, join(root, "proj"), "other").ok, false);
	assert.equal(commitStaged(root, join(root, "proj", "photos"), join(root, "proj"), "photos").ok, false);
	assert.equal(commitStaged(root, staged, join(root, "proj"), "..").ok, false);
	assert.equal(commitStaged(root, join(root, "proj", ".staging", "not-an-id", "photos"), join(root, "proj"), "photos").ok, false);
	assert.equal(existsSync(join(root, "proj", "photos")), false);
});

test("commitStaged refuses a destination outside the workspace or inside staging", () => {
	const root = workspace();
	const staged = stage(root, "proj", ID_A, "photos", { "a.txt": "x" });
	const outside = commitStaged(root, staged, join(root, "..", "elsewhere"), "photos");
	assert.equal(outside.ok, false);
	assert.equal(outside.ok === false && outside.status, 400);
	const inside = commitStaged(root, staged, join(root, "proj", ".staging", ID_B), "photos");
	assert.equal(inside.ok, false);
	assert.equal(existsSync(join(root, "elsewhere")), false);
});

test("commitStaged refuses a symlinked destination parent (BUG-09)", () => {
	const root = workspace();
	const staged = stage(root, "proj", ID_A, "photos", { "a.txt": "x" });
	mkdirSync(join(root, "real"), { recursive: true });
	symlinkSync(join(root, "real"), join(root, "proj", "link"));
	const r = commitStaged(root, staged, join(root, "proj", "link"), "photos");
	assert.equal(r.ok, false);
	assert.equal(r.ok === false && r.status, 400);
	assert.equal(existsSync(join(root, "real", "photos")), false, "nothing lands through the symlink");
});

test("commitStaged reports a missing staged folder as 404", () => {
	const root = workspace();
	const r = commitStaged(root, join(root, "proj", ".staging", ID_A, "gone"), join(root, "proj"), "gone");
	assert.equal(r.ok === false && r.status, 404);
});

test("discardStaged removes the whole id folder and is safe to repeat", () => {
	const root = workspace();
	stage(root, "proj", ID_A, "photos", { "a.txt": "x" });
	assert.ok(discardStaged(root, join(root, "proj", ".staging", ID_A)).ok);
	assert.equal(existsSync(join(root, "proj", ".staging", ID_A)), false);
	assert.ok(discardStaged(root, join(root, "proj", ".staging", ID_A)).ok);
	assert.equal(discardStaged(root, join(root, "proj")).ok, false);
	assert.equal(discardStaged(root, join(root, "proj", ".staging", "short")).ok, false);
});

test("sweepUploadTemps removes only old real-shaped .upload-<16 hex> temps (bug 14, bug D)", () => {
	const root = workspace();
	const now = Date.now();
	const old = new Date(now - UPLOAD_TMP_MAX_AGE_MS - 60_000);
	const put = (rel: string, when: Date) => {
		const full = join(root, rel);
		mkdirSync(join(full, ".."), { recursive: true });
		writeFileSync(full, "partial");
		utimesSync(full, when, when);
		return full;
	};
	// Every deleted/kept-by-shape fixture below uses the real temp shape `.upload-<16 lowercase hex>`
	// (runner/file-worker.ts: randomBytes(8).toString("hex")), so the kept assertions are non-vacuous:
	// each fixture would be removed if it were old, a regular file, and in a visited directory.
	// Old temps at the root and nested in a destination dir go; a fresh temp (a live upload) stays.
	put(".upload-1111111111111111", old);
	put(join("proj", "inbox", ".upload-2222222222222222"), old);
	put(join("proj", ".upload-3333333333333333"), new Date(now));
	// Not temps: an old ordinary file and an old real-shaped directory are left alone.
	put(join("proj", "keep.txt"), old);
	const tempDir = join(root, "proj", ".upload-4444444444444444");
	mkdirSync(tempDir, { recursive: true });
	utimesSync(tempDir, old, old);
	// User files that merely start with `.upload-` survive however old they are (bug D).
	put(join("proj", ".upload-notes.txt"), old);
	put(join("proj", ".upload-config.json"), old);
	// Near-miss shapes survive: 15 hex chars, and 16 uppercase-hex chars.
	put(join("proj", `.upload-${"a".repeat(15)}`), old);
	put(join("proj", ".upload-ABCDEF0123456789"), old);
	// .staging is owned by sweepStaging, not the upload sweep.
	put(join("proj", ".staging", ID_A, ".upload-5555555555555555"), old);
	// Real-shaped temps under skipped dirs survive and are not counted.
	put(join("proj", ".git", ".upload-8888888888888888"), old);
	put(join("proj", "node_modules", ".upload-9999999999999999"), old);
	// Depth counting: the walk starts at the root with depth 0, so a directory directly under the
	// root is depth 1. A temp whose parent is 8 levels below the root (root/level1/.../level8) is
	// still checked and removed; a temp whose parent is 9 levels below is never visited.
	const levels = (n: number) => Array.from({ length: n }, (_v, i) => `level${i + 1}`);
	put(join(...levels(8), ".upload-bbbbbbbbbbbbbbbb"), old);
	put(join(...levels(9), ".upload-cccccccccccccccc"), old);
	// An old real-shaped symlink to a file survives: only regular files are removed. Age the link
	// itself with lutimesSync (lstat semantics), not just its target, so the check is non-vacuous.
	const linkTarget = join(root, "proj", "symlink-target.txt");
	writeFileSync(linkTarget, "target");
	utimesSync(linkTarget, old, old);
	const tempLink = join(root, "proj", ".upload-7777777777777777");
	symlinkSync(linkTarget, tempLink);
	lutimesSync(tempLink, old, old);
	// A symlinked dir is never followed into.
	const outside = workspace();
	const outsideTemp = join(outside, ".upload-6666666666666666");
	writeFileSync(outsideTemp, "partial");
	utimesSync(outsideTemp, old, old);
	symlinkSync(outside, join(root, "dirlink"));
	assert.equal(sweepUploadTemps(root, now), 3, "only the root, nested and depth-8 old shaped temps are removed");
	assert.equal(existsSync(join(root, ".upload-1111111111111111")), false);
	assert.equal(existsSync(join(root, "proj", "inbox", ".upload-2222222222222222")), false);
	assert.equal(existsSync(join(root, ...levels(8), ".upload-bbbbbbbbbbbbbbbb")), false, "temp in a depth-8 parent removed");
	assert.equal(existsSync(join(root, "proj", ".upload-3333333333333333")), true, "fresh temp kept");
	assert.equal(existsSync(join(root, "proj", "keep.txt")), true);
	assert.equal(existsSync(tempDir), true, "old shaped directory kept");
	assert.equal(existsSync(join(root, "proj", ".upload-notes.txt")), true, ".upload-notes.txt kept");
	assert.equal(existsSync(join(root, "proj", ".upload-config.json")), true, ".upload-config.json kept");
	assert.equal(existsSync(join(root, "proj", `.upload-${"a".repeat(15)}`)), true, "15-hex-char temp kept");
	assert.equal(existsSync(join(root, "proj", ".upload-ABCDEF0123456789")), true, "uppercase-hex temp kept");
	assert.equal(existsSync(join(root, "proj", ".staging", ID_A, ".upload-5555555555555555")), true, "staging untouched");
	assert.equal(existsSync(join(root, "proj", ".git", ".upload-8888888888888888")), true, ".git temp kept");
	assert.equal(existsSync(join(root, "proj", "node_modules", ".upload-9999999999999999")), true, "node_modules temp kept");
	assert.equal(existsSync(join(root, ...levels(9), ".upload-cccccccccccccccc")), true, "temp in a depth-9 parent never visited");
	assert.equal(existsSync(tempLink), true, "old shaped symlink-to-file kept");
	assert.equal(existsSync(linkTarget), true, "symlink target kept");
	assert.equal(existsSync(outsideTemp), true, "nothing removed through a symlink");
	assert.equal(sweepUploadTemps(join(root, "missing"), now), 0);
});

test("sweepStaging removes only old staging folders", () => {
	const root = workspace();
	const oldDir = join(root, "proj", ".staging", ID_A);
	const freshDir = join(root, "proj", ".staging", ID_B);
	stage(root, "proj", ID_A, "old", { "a.txt": "x" });
	stage(root, "proj", ID_B, "new", { "b.txt": "y" });
	const now = Date.now();
	const old = new Date(now - 25 * 60 * 60 * 1000);
	utimesSync(oldDir, old, old);
	mkdirSync(join(root, "proj", ".staging", "not-an-id"));
	assert.equal(sweepStaging(root, now), 1);
	assert.deepEqual(readdirSync(join(root, "proj", ".staging")).sort(), [ID_B, "not-an-id"]);
	assert.equal(existsSync(freshDir), true);
	assert.equal(sweepStaging(join(root, "missing"), now), 0);
});
