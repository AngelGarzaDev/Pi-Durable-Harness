// Per-folder secret grants: default none, add and remove, save and load, bad file fails closed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hasGrant, hasGrantForFolder, loadGrants, noGrantMessage, saveGrants, withGrant, grantsFile } from "../src/secret-grants.ts";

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
	g = withGrant(g, "", "github_repo_token", true);
	assert.equal(hasGrant(g, "", "github_repo_token"), true, "workspace root is its own folder");
	g = withGrant(g, "proj", "github_repo_token", false);
	assert.equal(hasGrant(g, "proj", "github_repo_token"), false);
	assert.equal(hasGrant(g, "", "github_repo_token"), true);
	assert.deepEqual(withGrant(g, "", "github_repo_token", false), {}, "empty folders are dropped");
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

// BUG-05: a folderless chat's effective folder is its private pdw-chat-<id> folder, which the settings
// UI can never grant (private names are refused there), so the "workspace root" grant ("") is what
// folderless chats match — and only folderless chats; a real folder never falls back to root.
test("hasGrantForFolder lets a private folder use the workspace-root grant", () => {
	const rootOnly = withGrant({}, "", "github_repo_token", true);
	assert.equal(hasGrantForFolder(rootOnly, "pdw-chat-7", "github_repo_token"), true);
	assert.equal(hasGrantForFolder(rootOnly, "", "github_repo_token"), true);
	const otherPrivate = withGrant({}, "pdw-chat-8", "github_repo_token", true);
	assert.equal(hasGrantForFolder(otherPrivate, "pdw-chat-7", "github_repo_token"), false, "another chat's private grant does not transfer");
	assert.equal(hasGrantForFolder({}, "pdw-chat-7", "github_repo_token"), false);
});

test("hasGrantForFolder does not let a real folder use the workspace-root grant", () => {
	const rootOnly = withGrant({}, "", "github_repo_token", true);
	assert.equal(hasGrantForFolder(rootOnly, "proj", "github_repo_token"), false);
	const own = withGrant(rootOnly, "proj", "github_repo_token", true);
	assert.equal(hasGrantForFolder(own, "proj", "github_repo_token"), true);
	assert.equal(hasGrantForFolder(own, "pdw-chat-7", "github_repo_token"), true, "private folder still matches root");
});
