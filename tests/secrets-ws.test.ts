// Secret store over WebSocket, end to end against the real app server (child process).
// Checks: list, refused changes before re-authentication, wrong app token refused, correct token opens the window,
// set and remove work, invalid names refused, values never sent back, and the audit log holds no values.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket } from "ws";
import { freePort } from "./helpers/free-port.ts";

const PORT = await freePort();
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = "s".repeat(40);
const SECRET_VALUE = "ghp_test_value_do_not_leak_0123456789";
let child: ChildProcess;
let ws: WebSocket;
let dataDir = "";
const messages: Record<string, any>[] = [];

before(async () => {
	const dir = mkdtempSync(join(tmpdir(), "pdw-secrets-ws-"));
	dataDir = join(dir, "data");
	writeFileSync(join(dir, "key"), "sk-ant-test-not-real\n");
	writeFileSync(join(dir, "token"), TOKEN + "\n");
	writeFileSync(join(dir, "runner_token"), "r".repeat(48) + "\n");
	writeFileSync(join(dir, "master_key"), "ab".repeat(32) + "\n");
	child = spawn(process.execPath, ["--import", "tsx", "src/server.ts"], {
		cwd: join(import.meta.dirname, ".."),
		env: {
			...process.env, HOST: "127.0.0.1", PORT: String(PORT), DATA_DIR: dataDir,
			ANTHROPIC_API_KEY_FILE: join(dir, "key"), APP_TOKEN_FILE: join(dir, "token"), RUNNER_TOKEN_FILE: join(dir, "runner_token"),
			MASTER_KEY_FILE: join(dir, "master_key"), RUNNER_URL: "http://127.0.0.1:9",
		},
		stdio: ["ignore", "pipe", "pipe"],
	});
	await new Promise<void>((resolve, reject) => {
		let out = "";
		child.stdout!.on("data", (d) => { out += d; if (out.includes("listening")) resolve(); });
		child.stderr!.on("data", (d) => { out += d; });
		child.on("exit", () => reject(new Error("server exited: " + out)));
	});
	const r = await fetch(`${BASE}/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: TOKEN }), redirect: "manual" });
	const cookie = (r.headers.get("set-cookie") ?? "").split(";")[0];
	assert.ok(cookie, "login cookie");
	ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`, { headers: { cookie, origin: BASE } });
	await new Promise<void>((resolve, reject) => { ws.on("open", () => resolve()); ws.on("error", reject); });
	ws.on("message", (d) => messages.push(JSON.parse(String(d))));
});

after(() => { ws?.close(); child?.kill(); });

// Sends one message and waits for the next reply of the given type.
async function ask(payload: Record<string, unknown>, type: string): Promise<Record<string, any>> {
	// Drop replies of this type that arrived earlier (the server also sends them unprompted), so the reply read is to this request.
	for (let i = messages.length - 1; i >= 0; i--) if (messages[i].type === type) messages.splice(i, 1);
	ws.send(JSON.stringify(payload));
	const end = Date.now() + 10_000;
	while (Date.now() < end) {
		const i = messages.findIndex((m) => m.type === type);
		if (i >= 0) return messages.splice(i, 1)[0];
		await new Promise((r) => setTimeout(r, 20));
	}
	throw new Error("no " + type);
}

test("secrets-list starts empty, locked, with the store on", async () => {
	const reply = await ask({ type: "secrets-list" }, "secrets");
	assert.equal(reply.available, true);
	assert.deepEqual(reply.names, []);
	assert.equal(reply.reauthed, false);
});

test("a change before re-authentication is refused and stores nothing", async () => {
	const reply = await ask({ type: "secrets-set", name: "github_token", value: SECRET_VALUE }, "result");
	assert.match(reply.error, /Enter the app token again/);
	const list = await ask({ type: "secrets-list" }, "secrets");
	assert.deepEqual(list.names, []);
});

test("a wrong app token does not unlock changes", async () => {
	const reply = await ask({ type: "secrets-reauth", token: "x".repeat(40) }, "result");
	assert.equal(reply.error, "That is not the app token.");
	const again = await ask({ type: "secrets-set", name: "github_token", value: SECRET_VALUE }, "result");
	assert.match(again.error, /Enter the app token again/);
});

test("the correct app token opens the window; set stores the value and the list shows only the name", async () => {
	const unlocked = await ask({ type: "secrets-reauth", token: TOKEN }, "secrets");
	assert.equal(unlocked.reauthed, true);
	const saved = await ask({ type: "secrets-set", name: "github_token", value: SECRET_VALUE }, "secrets");
	assert.equal(saved.reauthed, true);
	assert.deepEqual(saved.names.map((s: any) => s.name), ["github_token"]);
	assert.equal(JSON.stringify(saved).includes(SECRET_VALUE), false, "reply never contains the value");
});

test("invalid names and empty values are refused", async () => {
	const badName = await ask({ type: "secrets-set", name: "Bad Name", value: "abc" }, "result");
	assert.match(badName.error, /Name must be/);
	const empty = await ask({ type: "secrets-set", name: "good_name", value: "" }, "result");
	assert.equal(empty.error, "Enter a value.");
});

test("the value is not on disk in plaintext", () => {
	const onDisk = readFileSync(join(dataDir, "secrets.json"), "utf8");
	assert.equal(onDisk.includes(SECRET_VALUE), false);
	assert.equal(onDisk.includes("ghp_"), false);
});

test("remove deletes the secret; removing an unknown name is an error", async () => {
	const removed = await ask({ type: "secrets-remove", name: "github_token" }, "secrets");
	assert.deepEqual(removed.names, []);
	const missing = await ask({ type: "secrets-remove", name: "github_token" }, "result");
	assert.equal(missing.error, "No secret with that name.");
});

test("the audit log records each attempt with no values", () => {
	const log = readFileSync(join(dataDir, "secrets-audit.log"), "utf8");
	const lines = log.trim().split("\n").map((l) => JSON.parse(l));
	assert.ok(lines.some((l) => l.action === "reauth" && l.outcome === "refused"));
	assert.ok(lines.some((l) => l.action === "reauth" && l.outcome === "ok"));
	assert.ok(lines.some((l) => l.action === "set" && l.name === "github_token" && l.outcome === "ok"));
	assert.ok(lines.some((l) => l.action === "remove" && l.name === "github_token" && l.outcome === "ok"));
	assert.equal(log.includes(SECRET_VALUE), false);
	assert.equal(log.includes(TOKEN), false, "the app token is never logged");
});

// The Anthropic key shares the store but has its own section in the UI, so the generic panel must not touch it.
const ANTHROPIC_KEY = "sk-ant-test-ws-key-9999";

test("the generic secret panel refuses the reserved Anthropic name", async () => {
	const set = await ask({ type: "secrets-set", name: "anthropic_api_key", value: "x".repeat(20) }, "result");
	assert.match(set.error, /provider key section/);
	const removed = await ask({ type: "secrets-remove", name: "anthropic_api_key" }, "result");
	assert.match(removed.error, /provider key section/);
});

test("saving the Anthropic key stores it encrypted, hides it from the panel, and clearing removes it", async () => {
	const saved = await ask({ type: "auth-set", key: ANTHROPIC_KEY }, "auth");
	assert.deepEqual(saved.anthropic, { source: "browser", hint: "…9999" });
	const listed = await ask({ type: "secrets-list" }, "secrets");
	assert.equal(listed.names.some((s: any) => s.name === "anthropic_api_key"), false);
	const onDisk = readFileSync(join(dataDir, "secrets.json"), "utf8");
	assert.equal(onDisk.includes("anthropic_api_key"), true);
	assert.equal(onDisk.includes(ANTHROPIC_KEY), false, "store holds no plaintext key");
	// credentials.json may not exist at all once the key is in the store; if it does, it must not hold the key.
	const legacyPath = join(dataDir, "credentials.json");
	const legacyText = existsSync(legacyPath) ? readFileSync(legacyPath, "utf8") : "";
	assert.equal(legacyText.includes(ANTHROPIC_KEY), false, "no plaintext copy in credentials.json");
	const cleared = await ask({ type: "auth-clear" }, "auth");
	assert.equal(cleared.anthropic.source, "secret");
	assert.equal(JSON.parse(readFileSync(join(dataDir, "secrets.json"), "utf8")).secrets?.anthropic_api_key, undefined);
});

test("the audit log records Anthropic key changes without the key", () => {
	const log = readFileSync(join(dataDir, "secrets-audit.log"), "utf8");
	assert.ok(log.split("\n").some((l) => l.includes('"name":"anthropic_api_key"') && l.includes('"action":"set"')));
	assert.equal(log.includes(ANTHROPIC_KEY), false);
});

// Per-folder grants for github_repo_token (docs/DESIGN.md). The window opened by the earlier tests is still open.
test("a grant needs the GitHub token to exist and a valid folder name", async () => {
	const missing = await ask({ type: "secret-grant", name: "github_repo_token", folder: "proj", on: true }, "result");
	assert.match(missing.error, /Save github_repo_token in Secrets/);
	await ask({ type: "secrets-set", name: "github_repo_token", value: SECRET_VALUE }, "secrets");
	const other = await ask({ type: "secret-grant", name: "other_name", folder: "proj", on: true }, "result");
	assert.match(other.error, /Only github_repo_token and paired GitHub keys/);
	const bad = await ask({ type: "secret-grant", name: "github_repo_token", folder: "../etc", on: true }, "result");
	assert.ok(bad.error.length > 0);
	const root = await ask({ type: "secret-grant", name: "github_repo_token", folder: "", on: true }, "result");
	assert.match(root.error, /no workspace-wide grant/, "the retired root folder refuses new grants");
});

test("granting a folder shows it in the grants list and only that folder; revoke removes it", async () => {
	const on = await ask({ type: "secret-grant", name: "github_repo_token", folder: "proj", on: true }, "secrets");
	assert.deepEqual(on.grants, { proj: ["github_repo_token"] });
	assert.ok(on.folders.includes("proj") && !on.folders.includes(""), "the retired root folder is gone");
	// The sidebar badge: the chat list after a grant names the folder; after revoke it does not (checked below).
	const chats = await ask({ type: "list" }, "chats");
	assert.deepEqual(chats.granted, ["proj"]);
	const off = await ask({ type: "secret-grant", name: "github_repo_token", folder: "proj", on: false }, "secrets");
	assert.deepEqual(off.grants, {});
	const after = await ask({ type: "list" }, "chats");
	assert.deepEqual(after.granted, []);
});

test("grant changes are audited without any value", () => {
	const log = readFileSync(join(dataDir, "secrets-audit.log"), "utf8");
	assert.ok(log.split("\n").some((l) => l.includes('"action":"grant"') && l.includes('"outcome":"ok"')));
	assert.ok(log.split("\n").some((l) => l.includes('"action":"revoke"') && l.includes('"outcome":"ok"')));
	assert.equal(log.includes(SECRET_VALUE), false);
});

// PLAN GP3: repo -> secret-name pairing (names only; values stay in the secret store). The reauth
// window opened by the earlier tests is still open.
test("GP3: a repo pairs with a saved key, that key can be granted, and unpairing closes both", async () => {
	const noSecret = await ask({ type: "settings.github-pair", repo: "acme/widgets", secret: "acme_token" }, "result");
	assert.match(noSecret.error, /Save acme_token in Secrets first/);
	const badRepo = await ask({ type: "settings.github-pair", repo: "not a repo", secret: "acme_token" }, "result");
	assert.match(badRepo.error, /not an owner\/repo name/);
	await ask({ type: "secrets-set", name: "acme_token", value: "ghp_acme_test_value_do_not_leak_0123456789" }, "secrets");
	const paired = await ask({ type: "settings.github-pair", repo: "Acme/Widgets", secret: "acme_token" }, "settings");
	assert.deepEqual(paired.githubRepos, [{ repo: "acme/widgets", secret: "acme_token" }]);
	const on = await ask({ type: "secret-grant", name: "acme_token", folder: "proj", on: true }, "secrets");
	assert.deepEqual(on.grants, { proj: ["acme_token"] });
	assert.deepEqual(on.githubRepos, [{ repo: "acme/widgets", secret: "acme_token" }]);
	await ask({ type: "secrets-set", name: "other_token", value: "ghp_other_test_value_do_not_leak_012345678" }, "secrets");
	const refused = await ask({ type: "secret-grant", name: "other_token", folder: "proj", on: true }, "result");
	assert.match(refused.error, /Only github_repo_token and paired GitHub keys/);
	const unpaired = await ask({ type: "settings.github-unpair", repo: "acme/widgets" }, "settings");
	assert.deepEqual(unpaired.githubRepos, []);
	const again = await ask({ type: "secret-grant", name: "acme_token", folder: "proj", on: true }, "result");
	assert.match(again.error, /Only github_repo_token and paired GitHub keys/);
	const off = await ask({ type: "secret-grant", name: "acme_token", folder: "proj", on: false }, "secrets");
	assert.deepEqual(off.grants, {});
});

test("GP3: github.test rejects a bad repo without network or echoing the candidate token", async () => {
	const reply = await ask({ type: "github.test", repo: "bad repo", token: "tok_test_value_never_leak" }, "github-test");
	assert.equal(reply.ok, false);
	assert.match(reply.error, /not an owner\/repo name/);
	assert.equal(JSON.stringify(reply).includes("tok_test_value_never_leak"), false);
});

test("GP5 reviewer: pair and unpair are audited by name only", () => {
	const log = readFileSync(join(dataDir, "secrets-audit.log"), "utf8");
	assert.ok(log.split("\n").some((l) => l.includes('"action":"pair"') && l.includes('"outcome":"ok"') && l.includes("acme_token")));
	assert.ok(log.split("\n").some((l) => l.includes('"action":"unpair"') && l.includes('"outcome":"ok"')));
	assert.equal(log.includes("ghp_acme_test_value"), false);
	assert.equal(log.includes("tok_test_value_never_leak"), false);
});
