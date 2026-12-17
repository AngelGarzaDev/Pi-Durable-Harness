// browser/snapshot.ts: keys are paths relative to the ROOT dir, so nested files keep their
// directories and same-named files in different dirs do not collide (the old server-inline
// snapshot keyed by the immediate parent and flattened nested paths).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { snapshotDir } from "../browser/snapshot.ts";

test("bug hunt: snapshotDir keys nested files by root-relative path without collisions", () => {
	const root = mkdtempSync(join(tmpdir(), "pdw-snapshot-"));
	try {
		writeFileSync(join(root, "x.png"), "root-x");
		mkdirSync(join(root, "sub", "deep"), { recursive: true });
		writeFileSync(join(root, "sub", "x.png"), "nested-x");
		writeFileSync(join(root, "sub", "deep", "y.txt"), "deep-y");
		const snap = snapshotDir(root, 1024);
		assert.deepEqual([...snap.keys()].sort(), ["sub/deep/y.txt", "sub/x.png", "x.png"], "nested paths keep their directories");
		assert.notEqual(snap.get("x.png"), snap.get("sub/x.png"), "same-named files in different dirs keep distinct entries");
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("bug hunt: snapshotDir skips files over the size cap and missing dirs", () => {
	const root = mkdtempSync(join(tmpdir(), "pdw-snapshot-"));
	try {
		writeFileSync(join(root, "big.bin"), "x".repeat(2048));
		writeFileSync(join(root, "small.bin"), "ok");
		const snap = snapshotDir(root, 1024);
		assert.deepEqual([...snap.keys()], ["small.bin"]);
		assert.equal(snapshotDir(join(root, "nope"), 1024).size, 0, "a missing dir snapshots empty instead of throwing");
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("bug hunt: snapshotDir skips symlinks instead of following them", () => {
	const root = mkdtempSync(join(tmpdir(), "pdw-snapshot-"));
	try {
		writeFileSync(join(root, "real.txt"), "real");
		mkdirSync(join(root, "realdir"));
		writeFileSync(join(root, "realdir", "inside.txt"), "inside");
		symlinkSync(join(root, "real.txt"), join(root, "link.txt"));
		symlinkSync(join(root, "realdir"), join(root, "linkdir"), "dir");
		const snap = snapshotDir(root, 1024);
		assert.deepEqual([...snap.keys()].sort(), ["real.txt", "realdir/inside.txt"], "symlinked files and dirs are skipped, not followed");
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});
