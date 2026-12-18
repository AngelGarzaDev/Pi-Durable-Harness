// Corrupt JSON stores must never crash startup or silently overwrite the unreadable
// original: reads log, keep a `<path>.bak-corrupt` copy, and start empty (BH1b).
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { FileCredentialStore } from "../src/secrets/credentials.ts";
import { SecretStore, encryptValue, secretsFile } from "../src/secrets/secret-store.ts";
import { loadWorkspaceConfigs, mcpDisabledFor, saveWorkspaceConfigs } from "../src/folders/workspace-config.ts";
import { loadSettings, readSettingsFile, saveSettings } from "../src/chats/settings.ts";
import { loadGrants, saveGrants, withGrant, grantsFile } from "../src/secrets/secret-grants.ts";
import { readJsonObjectFile } from "../src/lib/json-file.ts";

function freshDir(prefix: string): string {
	return mkdtempSync(join(tmpdir(), prefix));
}

test("credentials: corrupt JSON starts empty (no throw) and keeps a .bak-corrupt copy", async () => {
	const dir = freshDir("pdw-cred-corrupt-");
	const path = join(dir, "credentials.json");
	writeFileSync(path, "{not json", { mode: 0o600 });
	const store = new FileCredentialStore(path);
	assert.deepEqual(await store.list(), []);
	assert.equal(readFileSync(path + ".bak-corrupt", "utf8"), "{not json", "corrupt original preserved");
});

test("credentials: non-object JSON and malformed/null entries are dropped, list() does not throw", async () => {
	const dir = freshDir("pdw-cred-shape-");
	const path = join(dir, "credentials.json");
	writeFileSync(path, JSON.stringify({ good: { type: "api_key", key: "k" }, bad: null, ugly: "x", notype: { key: "k" } }), { mode: 0o600 });
	const store = new FileCredentialStore(path);
	assert.deepEqual(await store.list(), [{ providerId: "good", type: "api_key" }]);
	assert.equal(await store.read("bad"), undefined);
	const path2 = join(dir, "credentials2.json");
	writeFileSync(path2, "null", { mode: 0o600 });
	const store2 = new FileCredentialStore(path2);
	assert.deepEqual(await store2.list(), []);
	assert.ok(existsSync(path2 + ".bak-corrupt"));
});

test("workspace-config: corrupt file fails closed (all MCP off), refuses saves, and recovers after repair", () => {
	const dir = freshDir("pdw-wcfg-corrupt-");
	const path = join(dir, "workspace-config.json");
	writeFileSync(path, "{broken");
	const loaded = loadWorkspaceConfigs(dir);
	assert.deepEqual(mcpDisabledFor(loaded["any-folder"], ["ssh-x", "web"]), ["ssh-x", "web"], "a corrupt file disables every MCP server instead of re-enabling them all");
	assert.equal(readFileSync(path + ".bak-corrupt", "utf8"), "{broken");
	assert.throws(() => saveWorkspaceConfigs(dir, { notes: { maxTurns: 3 } }), /corrupt/, "saves refuse to overwrite a corrupt file");
	assert.equal(readFileSync(path, "utf8"), "{broken", "the corrupt original is unchanged after the refused save");
	assert.equal(readFileSync(path + ".bak-corrupt", "utf8"), "{broken", "the backup is unchanged after the refused save");
	writeFileSync(path, "{}");
	assert.deepEqual(loadWorkspaceConfigs(dir), {}, "after repair the file loads normally again");
	saveWorkspaceConfigs(dir, { notes: { maxTurns: 3 } });
	assert.deepEqual(loadWorkspaceConfigs(dir), { notes: { maxTurns: 3 } });
	writeFileSync(path, "[]");
	assert.deepEqual(mcpDisabledFor(loadWorkspaceConfigs(dir)["any-folder"], ["ssh-x"]), ["ssh-x"], "non-object top level also fails closed");
});

test("settings: corrupt file reads {}, keeps copy, and saveSettings preserves the copy and other loads", () => {
	const dir = freshDir("pdw-settings-corrupt-");
	const path = join(dir, "settings.json");
	writeFileSync(path, "{broken");
	assert.deepEqual(readSettingsFile(dir), {});
	assert.equal(loadSettings(dir), undefined);
	assert.equal(readFileSync(path + ".bak-corrupt", "utf8"), "{broken");
	saveSettings(dir, { modelId: "small", contextLimit: 100000, maxTurns: 5 });
	assert.equal(readFileSync(path + ".bak-corrupt", "utf8"), "{broken", "corrupt copy survives saveSettings");
});

test("secret grants: corrupt file fails closed ({}), keeps copy, and a toggle save preserves it", () => {
	const dir = freshDir("pdw-grants-corrupt-");
	const path = grantsFile(dir);
	writeFileSync(path, "{broken", { mode: 0o600 });
	assert.deepEqual(loadGrants(dir), {});
	assert.equal(readFileSync(path + ".bak-corrupt", "utf8"), "{broken");
	saveGrants(dir, withGrant(loadGrants(dir), "notes", "github_token", true));
	assert.equal(readFileSync(path + ".bak-corrupt", "utf8"), "{broken", "corrupt copy survives the toggle save");
	assert.deepEqual(loadGrants(dir), { notes: ["github_token"] });
});

test("secret store: malformed entries are dropped (list does not throw, has() is honest); corrupt JSON keeps a copy", () => {
	const dir = freshDir("pdw-secrets-shape-");
	const key = randomBytes(32);
	const good = encryptValue(key, "good_secret", "value1");
	writeFileSync(secretsFile(dir), JSON.stringify({ version: 1, secrets: { good_secret: good, badNow: null, ugly: 42 } }), { mode: 0o600 });
	const store = new SecretStore(dir, key);
	assert.equal(store.has("badNow"), false, "malformed entry is not reported present");
	assert.equal(store.has("ugly"), false);
	assert.deepEqual(store.list(), [{ name: "good_secret", updatedAt: good.updatedAt }]);
	assert.equal(store.read("good_secret"), "value1");
	assert.ok(existsSync(secretsFile(dir) + ".bak-corrupt"), "dropped-entry file preserved");

	const dir2 = freshDir("pdw-secrets-corrupt-");
	writeFileSync(secretsFile(dir2), "{broken", { mode: 0o600 });
	const store2 = new SecretStore(dir2, key);
	assert.deepEqual(store2.list(), []);
	assert.equal(readFileSync(secretsFile(dir2) + ".bak-corrupt", "utf8"), "{broken");
	store2.set("fresh_secret", "v");
	assert.equal(readFileSync(secretsFile(dir2) + ".bak-corrupt", "utf8"), "{broken", "corrupt copy survives the first set()");
});

test("json-file: corrupt backups are private from creation and rotate after a repair", () => {
	const dir = freshDir("pdw-jsonfile-");
	const path = join(dir, "store.json");
	writeFileSync(path, "{bad1", { mode: 0o644 });
	readJsonObjectFile(path, "test-store");
	assert.equal(readFileSync(path + ".bak-corrupt", "utf8"), "{bad1");
	assert.equal(statSync(path + ".bak-corrupt").mode & 0o777, 0o600, "backup must be private from the moment it is created");
	writeFileSync(path, "{}", { mode: 0o644 });
	assert.deepEqual(readJsonObjectFile(path, "test-store"), {}, "the repaired file parses (and clears the corruption report)");
	writeFileSync(path, "{bad2", { mode: 0o644 });
	readJsonObjectFile(path, "test-store");
	assert.equal(readFileSync(path + ".bak-corrupt", "utf8"), "{bad2", "a fresh corruption after repair gets a fresh backup");
	assert.equal(readFileSync(path + ".bak-corrupt.prev", "utf8"), "{bad1", "the previous backup is rotated aside, not silently kept forever");
});
