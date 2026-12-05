import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { allowedUnderScope, scopeRoot, validScope } from "../runner/confine.ts";

// A fake workspace: /ws/alpha, /ws/beta, /ws/notes.txt, and /ws/alpha/sub. /outside is next to the workspace.
function fixture() {
	const base = realpathSync(mkdtempSync(join(tmpdir(), "pdw-confine-")));
	const root = join(base, "ws");
	mkdirSync(join(root, "alpha", "sub"), { recursive: true });
	mkdirSync(join(root, "beta"));
	writeFileSync(join(root, "notes.txt"), "parent");
	writeFileSync(join(root, "alpha", "a.txt"), "a");
	writeFileSync(join(root, "beta", "b.txt"), "b");
	mkdirSync(join(base, "outside"));
	writeFileSync(join(base, "outside", "secret.txt"), "x");
	return { base, root };
}

const confined = { folder: "alpha", orchestrator: false };
const orchestrator = { folder: "alpha", orchestrator: true };

test("validScope accepts a plain folder name and a boolean switch only", () => {
	assert.equal(validScope(confined), true);
	assert.equal(validScope({ folder: "alpha", orchestrator: "yes" }), false);
	assert.equal(validScope({ folder: "../etc", orchestrator: false }), false);
	assert.equal(validScope({ folder: "a/b", orchestrator: false }), false);
	assert.equal(validScope({ folder: "..", orchestrator: false }), false);
	assert.equal(validScope({ folder: "", orchestrator: false }), false);
	assert.equal(validScope(undefined), false);
});

test("scopeRoot is the folder for a confined chat and the workspace for an orchestrator", () => {
	const { root } = fixture();
	assert.equal(scopeRoot(root, confined), `${root}/alpha`);
	assert.equal(scopeRoot(root, orchestrator), root);
	assert.equal(scopeRoot(root, { folder: "../x", orchestrator: false } as never), undefined);
});

test("a confined chat reaches its own folder and nothing beside it", () => {
	const { root } = fixture();
	assert.equal(allowedUnderScope(root, confined, `${root}/alpha`, "a.txt"), true);
	assert.equal(allowedUnderScope(root, confined, `${root}/alpha`, "sub/new.txt"), true);
	assert.equal(allowedUnderScope(root, confined, `${root}/alpha`, `${root}/alpha/sub`), true);
});

test("a confined chat cannot see the parent workspace or a sibling folder", () => {
	const { root } = fixture();
	const base = `${root}/alpha`;
	assert.equal(allowedUnderScope(root, confined, base, "../notes.txt"), false, "parent file");
	assert.equal(allowedUnderScope(root, confined, base, `${root}/notes.txt`), false, "absolute parent file");
	assert.equal(allowedUnderScope(root, confined, base, "../beta/b.txt"), false, "sibling folder");
	assert.equal(allowedUnderScope(root, confined, base, ".."), false, "parent directory itself");
	assert.equal(allowedUnderScope(root, confined, base, "/etc/passwd"), false);
});

test("a confined chat refuses a symlink in its folder that points outside it", () => {
	const { root, base: b } = fixture();
	symlinkSync(join(root, "notes.txt"), join(root, "alpha", "up.txt"));
	symlinkSync(join(b, "outside"), join(root, "alpha", "out"));
	assert.equal(allowedUnderScope(root, confined, `${root}/alpha`, "up.txt"), false);
	assert.equal(allowedUnderScope(root, confined, `${root}/alpha`, "out/secret.txt"), false);
});

test("a folder that is itself a symlink to outside is refused even for its own files", () => {
	const { root, base: b } = fixture();
	symlinkSync(join(b, "outside"), join(root, "evil"));
	const scope = { folder: "evil", orchestrator: false };
	assert.equal(allowedUnderScope(root, scope, `${root}/evil`, "secret.txt"), false);
});

test("an orchestrator reaches the parent and all subdirectories", () => {
	const { root } = fixture();
	const base = `${root}/alpha`;
	assert.equal(allowedUnderScope(root, orchestrator, base, "../notes.txt"), true, "parent file");
	assert.equal(allowedUnderScope(root, orchestrator, base, "../beta/b.txt"), true, "sibling folder");
	assert.equal(allowedUnderScope(root, orchestrator, base, `${root}`), true, "workspace root");
});

test("an orchestrator still cannot leave the workspace", () => {
	const { root, base: b } = fixture();
	assert.equal(allowedUnderScope(root, orchestrator, `${root}/alpha`, "../../outside/secret.txt"), false);
	assert.equal(allowedUnderScope(root, orchestrator, `${root}/alpha`, join(b, "outside", "secret.txt")), false);
});

test("no scope means no access", () => {
	const { root } = fixture();
	assert.equal(allowedUnderScope(root, undefined, root, "notes.txt"), false);
});
