// Runner-side folder adopt (runner/folders/adopt.ts): the app container has no workspace mount, so at
// start-up the server asks the runner (batched, via the file worker — Card 2B, bugs 11/16) to move
// each pdw-chat-<id> folder into chat-<id>. Idempotent, symlinks refused, collisions preserved
// as <name>.migrated-<id>.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { adoptPrivateFolder, adoptPrivateFolders } from "../runner/folders/adopt.js";

function layout() {
	const root = mkdtempSync(join(tmpdir(), "pdw-folder-adopt-"));
	return root;
}

function put(root: string, rel: string, text: string): void {
	const path = join(root, rel);
	mkdirSync(join(path, ".."), { recursive: true });
	writeFileSync(path, text);
}

test("adopt: a missing private folder is an idempotent no-op", () => {
	const root = layout();
	assert.deepEqual(adoptPrivateFolder(root, "7"), { ok: true, moved: false });
	assert.deepEqual(adoptPrivateFolder(root, 7), { ok: true, moved: false });
});

test("adopt: renames pdw-chat-<id> to chat-<id> when the destination is absent", () => {
	const root = layout();
	put(root, "pdw-chat-7/hello.txt", "hello\n");
	assert.deepEqual(adoptPrivateFolder(root, "7"), { ok: true, moved: true });
	assert.equal(readFileSync(join(root, "chat-7/hello.txt"), "utf8"), "hello\n");
	assert.equal(existsSync(join(root, "pdw-chat-7")), false);
	// A second call (next start) is a no-op.
	assert.deepEqual(adoptPrivateFolder(root, "7"), { ok: true, moved: false });
});

test("adopt: merges into an existing chat-<id>, preserving collisions as .migrated-<id>", () => {
	const root = layout();
	put(root, "pdw-chat-7/shared.txt", "private\n");
	put(root, "pdw-chat-7/only-private.txt", "private only\n");
	put(root, "chat-7/shared.txt", "existing\n");
	assert.deepEqual(adoptPrivateFolder(root, "7"), { ok: true, moved: true });
	assert.equal(readFileSync(join(root, "chat-7/shared.txt"), "utf8"), "existing\n");
	assert.equal(readFileSync(join(root, "chat-7/shared.txt.migrated-7"), "utf8"), "private\n");
	assert.equal(readFileSync(join(root, "chat-7/only-private.txt"), "utf8"), "private only\n");
	assert.equal(existsSync(join(root, "pdw-chat-7")), false);
});

test("adopt: a symlinked private folder is refused, never followed", () => {
	const root = layout();
	mkdirSync(join(root, "elsewhere"));
	put(root, "elsewhere/secret.txt", "secret\n");
	symlinkSync(join(root, "elsewhere"), join(root, "pdw-chat-7"));
	const result = adoptPrivateFolder(root, "7");
	assert.equal(result.ok, false);
	assert.equal(existsSync(join(root, "chat-7")), false);
	assert.equal(readFileSync(join(root, "elsewhere/secret.txt"), "utf8"), "secret\n");
});

test("adopt: a symlinked destination is refused", () => {
	const root = layout();
	mkdirSync(join(root, "elsewhere"));
	put(root, "pdw-chat-7/hello.txt", "hello\n");
	symlinkSync(join(root, "elsewhere"), join(root, "chat-7"));
	const result = adoptPrivateFolder(root, "7");
	assert.equal(result.ok, false);
	assert.equal(readFileSync(join(root, "pdw-chat-7/hello.txt"), "utf8"), "hello\n");
});

test("adopt batch: mixed moved/missing/bad/symlink ids, deduped in order, never blocks the rest", () => {
	const root = layout();
	put(root, "pdw-chat-7/hello.txt", "seven\n");
	put(root, "pdw-chat-9/hello.txt", "nine\n");
	mkdirSync(join(root, "elsewhere"));
	symlinkSync(join(root, "elsewhere"), join(root, "pdw-chat-11"));
	const batch = adoptPrivateFolders(root, ["11", "7", "8", "abc", "7", "9", "../7", "abc", "11"]);
	assert.deepEqual(batch.results, [
		{ id: "7", moved: true },
		{ id: "8", moved: false },
		{ id: "9", moved: true },
	]);
	assert.deepEqual(
		batch.failures.map((f) => [f.id, f.status]),
		[
			["11", 400],
			["abc", 400],
			["../7", 400],
		],
	);
	assert.match(batch.failures[0].error, /real folder/);
	assert.equal(readFileSync(join(root, "chat-7/hello.txt"), "utf8"), "seven\n");
	assert.equal(readFileSync(join(root, "chat-9/hello.txt"), "utf8"), "nine\n");
	// A repeat batch is an idempotent no-op (next-start retry semantics).
	assert.deepEqual(adoptPrivateFolders(root, ["7", "9"]), {
		results: [
			{ id: "7", moved: false },
			{ id: "9", moved: false },
		],
		failures: [],
	});
});

test("adopt batch: non-array ids is one 400 failure, empty array is empty, numeric ids dedupe with strings", () => {
	const root = layout();
	put(root, "pdw-chat-7/hello.txt", "seven\n");
	assert.deepEqual(adoptPrivateFolders(root, "7"), {
		results: [],
		failures: [{ id: "7", status: 400, error: "A list of numeric chat ids is required." }],
	});
	assert.deepEqual(adoptPrivateFolders(root, []), { results: [], failures: [] });
	assert.deepEqual(adoptPrivateFolders(root, [7, "7"]), { results: [{ id: "7", moved: true }], failures: [] });
});

// Static wiring pin, flipped deliberately for Card 2B (bugs 11/16): the app has no workspace mount
// in deployment, so the migration alone cannot move folders there — but startup must now make ONE
// batched runner call (via the file worker) for the whole adopt list, instead of one call per id,
// and the runner process must no longer rename folders itself (no adoptPrivateFolder(ROOT...)).
// F5-1 flip (agent_a-sanctioned): the adopt block moved verbatim server.ts -> src/bootstrap.ts
// in bootstrapPreHarness; its literals are now pinned there, server.ts keeps the bootstrap call.
test("wiring: server startup posts one batched adopt-private-all to the runner, adopted via the file worker", () => {
	const repo = join(import.meta.dirname, "..");
	const server = readFileSync(join(repo, "src/server.ts"), "utf8");
	const bootstrap = readFileSync(join(repo, "src/bootstrap.ts"), "utf8");
	const migration = readFileSync(join(repo, "src/folders/folder-migration.ts"), "utf8");
	const runner = readFileSync(join(repo, "runner/server.ts"), "utf8");
	const worker = readFileSync(join(repo, "runner/file-worker.ts"), "utf8");
	assert.match(migration, /adoptIds/);
	assert.match(server, /await bootstrapPreHarness\(config\)/);
	assert.match(bootstrap, /folderMigration\.adoptIds/);
	assert.match(bootstrap, /\/v1\/folder\/adopt-private-all/);
	assert.match(bootstrap, /ids:\s*folderMigration\.adoptIds/);
	assert.equal(bootstrap.match(/adopt-private-all/g)?.length, 1, "exactly one batched adopt fetch in src/bootstrap.ts");
	assert.doesNotMatch(bootstrap, /for \(const id of folderMigration\.adoptIds\)/);
	assert.doesNotMatch(bootstrap, /\/v1\/folder\/adopt-private`/);
	// PR4-3 flip (same strength): the adopt fetch now goes through RunnerClient; the path/timeout/count pins above stay.
	assert.match(bootstrap, /new RunnerClient\(/);
	assert.match(bootstrap, /AbortSignal\.timeout\(3000\)/);
	assert.match(bootstrap, /Array\.isArray\(data\.failures\)/);
	assert.match(runner, /\/v1\/folder\/adopt-private-all/);
	assert.match(runner, /folderAdoptAll/);
	assert.doesNotMatch(runner, /adoptPrivateFolder\(ROOT/);
	assert.match(worker, /case "folderAdoptAll": return adoptPrivateFolders\(MOUNT, req\.ids\)/);
});

test("adopt: non-numeric ids are refused", () => {
	const root = layout();
	for (const bad of ["", "abc", "7x", "../7", "7/8", null, undefined, {}, []]) {
		const result = adoptPrivateFolder(root, bad);
		assert.equal(result.ok, false, `id ${JSON.stringify(bad)} refused`);
		if (!result.ok) assert.equal(result.status, 400);
	}
});
