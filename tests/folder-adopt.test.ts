// Runner-side folder adopt (runner/folder-adopt.ts): the app container has no workspace mount, so at
// start-up the server asks the runner to move each pdw-chat-<id> folder into chat-<id>. Idempotent,
// symlinks refused, collisions preserved as <name>.migrated-<id>.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { adoptPrivateFolder } from "../runner/folder-adopt.js";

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

// Static wiring pin: the app has no workspace mount in deployment, so the migration alone cannot move
// folders there. The server must ask the runner, and the runner must expose the scoped route.
test("wiring: server startup posts adopt-private to the runner for each adoptId", () => {
	const repo = join(import.meta.dirname, "..");
	const server = readFileSync(join(repo, "src/server.ts"), "utf8");
	const migration = readFileSync(join(repo, "src/folder-migration.ts"), "utf8");
	const runner = readFileSync(join(repo, "runner/server.ts"), "utf8");
	assert.match(migration, /adoptIds/);
	assert.match(server, /folderMigration\.adoptIds/);
	assert.match(server, /\/v1\/folder\/adopt-private/);
	assert.match(server, /AbortSignal\.timeout\(3000\)/);
	assert.match(runner, /\/v1\/folder\/adopt-private/);
	assert.match(runner, /adoptPrivateFolder\(ROOT/);
});

test("adopt: non-numeric ids are refused", () => {
	const root = layout();
	for (const bad of ["", "abc", "7x", "../7", "7/8", null, undefined, {}, []]) {
		const result = adoptPrivateFolder(root, bad);
		assert.equal(result.ok, false, `id ${JSON.stringify(bad)} refused`);
		if (!result.ok) assert.equal(result.status, 400);
	}
});
