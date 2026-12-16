// Per-folder secret grants: default none, add and remove, save and load, bad file fails closed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hasGrant, hasGrantForFolder, loadGrants, migrateRootGrants, noGrantMessage, saveGrants, withGrant, grantsFile } from "../src/secrets/secret-grants.ts";

test("a folder starts with no grants", () => {
	const dir = mkdtempSync(join(tmpdir(), "pdw-grants-"));
	const grants = loadGrants(dir);
	assert.deepEqual(grants, {});
	assert.equal(hasGrant(grants, "proj", "github_repo_token"), false);
	assert.equal(hasGrant(grants, "", "github_repo_token"), false);
});

test("grant and revoke are per folder and leave other folders alone", () => {
	let g = withGrant({}, "proj", "github_repo_token", true);
	assert.equal(hasGrant(g, "proj", "github_repo_token"), true);
	assert.equal(hasGrant(g, "other", "github_repo_token"), false);
	g = withGrant(g, "proj", "github_repo_token", false);
	assert.equal(hasGrant(g, "proj", "github_repo_token"), false);
	assert.deepEqual(g, {}, "empty folders are dropped");
});

test("withGrant refuses the retired workspace-root (\"\") folder", () => {
	const before = { proj: ["a"] };
	assert.deepEqual(withGrant(before, "", "github_repo_token", true), before, "granting the root folder is a no-op");
	assert.deepEqual(withGrant(before, "", "a", false), before, "revoking from the root folder is a no-op too");
	assert.equal(hasGrant(withGrant(before, "", "github_repo_token", true), "", "github_repo_token"), false);
	assert.deepEqual(withGrant({}, "", "github_repo_token", true), {});
	assert.deepEqual(before, { proj: ["a"] }, "the object it was given is not changed");
});

test("withGrant does not change the object it was given", () => {
	const before = { proj: ["a"] };
	withGrant(before, "proj", "b", true);
	assert.deepEqual(before, { proj: ["a"] });
});

test("save then load round-trips", () => {
	const dir = mkdtempSync(join(tmpdir(), "pdw-grants-"));
	const g = withGrant({}, "proj", "github_repo_token", true);
	saveGrants(dir, g);
	assert.deepEqual(loadGrants(dir), g);
});

test("a corrupt or wrong-shaped file gives no grants", () => {
	const dir = mkdtempSync(join(tmpdir(), "pdw-grants-"));
	writeFileSync(grantsFile(dir), "{not json");
	assert.deepEqual(loadGrants(dir), {});
	writeFileSync(grantsFile(dir), JSON.stringify(["proj"]));
	assert.deepEqual(loadGrants(dir), {});
});

test("the no-grant message names the secret and no value", () => {
	assert.equal(noGrantMessage("github_repo_token"), "This folder has no access to github_repo_token. Ask the user to grant it under Secrets.");
});

// Phase 3: the BUG-05 root-grant fallback is removed. A legacy "" entry may still be on disk (loadGrants
// keeps it for the migration), but hasGrantForFolder matches only a folder's own entries — never "",
// never a private/unfiled folder via the root grant. Migrated chats get the grant under their own
// folder name (migrateRootGrants, tested below and in tests/folder-migration.test.ts).
test("hasGrantForFolder matches only the folder's own grant (no root fallback)", () => {
	const grants = { "": ["github_repo_token"], proj: ["github_repo_token"], "chat-7": ["other"], "pdw-chat-8": ["github_repo_token"] };
	assert.equal(hasGrantForFolder(grants, "proj", "github_repo_token"), true, "a real folder matches its own grant");
	assert.equal(hasGrantForFolder(grants, "", "github_repo_token"), false, "the root folder itself never matches");
	assert.equal(hasGrantForFolder(grants, "pdw-chat-7", "github_repo_token"), false, "no root fallback for a (retired) private folder");
	assert.equal(hasGrantForFolder(grants, "chat-7", "github_repo_token"), false, "no root fallback for an unfiled folder");
	assert.equal(hasGrantForFolder(grants, "chat-7", "other"), true, "an unfiled folder matches its own grant");
	assert.equal(hasGrantForFolder(grants, "pdw-chat-7", "github_repo_token"), false, "another chat's private grant does not transfer either");
	assert.equal(hasGrantForFolder({}, "proj", "github_repo_token"), false);
});

test("loadGrants keeps a legacy root entry for the migration, but it never matches", () => {
	const dir = mkdtempSync(join(tmpdir(), "pdw-grants-"));
	writeFileSync(grantsFile(dir), JSON.stringify({ "": ["github_repo_token"], proj: ["x"] }));
	const grants = loadGrants(dir);
	assert.deepEqual(grants, { "": ["github_repo_token"], proj: ["x"] }, "the raw root entry is kept so migrateRootGrants can copy it");
	assert.equal(hasGrantForFolder(grants, "", "github_repo_token"), false);
	assert.equal(hasGrantForFolder(grants, "chat-7", "github_repo_token"), false);
	assert.equal(hasGrantForFolder(grants, "proj", "x"), true);
});

test("migrateRootGrants copies the root grant to the listed folders only, merges without duplicates, deletes root", () => {
	const before = { "": ["b", "a"], proj: ["a", "c"], other: ["x"] };
	const after = migrateRootGrants(before, ["proj", "chat-7", "proj"]);
	assert.deepEqual(after, { proj: ["a", "b", "c"], other: ["x"], "chat-7": ["a", "b"] });
	assert.deepEqual(before, { "": ["b", "a"], proj: ["a", "c"], other: ["x"] }, "pure: the input is not changed");
	assert.deepEqual(migrateRootGrants(before, []), { proj: ["a", "c"], other: ["x"] }, "root is deleted even with no folders to migrate to");
	assert.deepEqual(migrateRootGrants({ proj: ["a"] }, ["chat-7"]), { proj: ["a"] }, "no root entry: nothing added, no empty folders created");
});
