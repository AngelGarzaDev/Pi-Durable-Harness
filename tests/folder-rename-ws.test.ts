// Folder rename over WebSocket, end to end: app (child process) + real runner (child process).
// Checks: bad, same, in-use and unknown names are refused; a rename needs no re-auth (it is reversible),
// moves the files on the runner, repoints the chats and their saved state, and a runner refusal changes nothing.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync, execFileSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket } from "ws";
import { freePort } from "./helpers/free-port.ts";
import { chatStateDbPath, openChatStateBackend } from "../src/chats/chat-state-db.ts";

// B4c flip: saved-state checks read a fresh backend connection, not chat-folders.json.
function backendFoldersFresh(dir: string): Record<string, string> {
	const backend = openChatStateBackend(chatStateDbPath(dir));
	try {
		return Object.fromEntries(backend.loadKind("chatFolders")) as Record<string, string>;
	} finally {
		backend.close();
	}
}

const APP_PORT = await freePort();
const RUNNER_PORT = await freePort();
const BASE = `http://127.0.0.1:${APP_PORT}`;
const TOKEN = "s".repeat(40);
const RUNNER_TOKEN = "r".repeat(48);
let runner: ChildProcess;
let child: ChildProcess;
let ws: WebSocket;
let dataDir = "";
let workspace = "";
const messages: Record<string, any>[] = [];

// Phase 2: every exec runs inside bwrap, including the app's folder mkdir and AGENTS.md probe during chat
// creation, so the tests that create chats in folders need a sandbox that can actually run here.
// Skip, don't fail (same probe as tests/runner-mcp.test.ts). The plan/runner unit tests below still run.
const BWRAP_OK = (() => {
	if (spawnSync("bwrap", ["--version"]).status !== 0) return false;
	try {
		execFileSync("bwrap", ["--unshare-user-try", "--ro-bind", "/", "/", "--", "true"], { stdio: "ignore", timeout: 5000 });
		return true;
	} catch {
		return false;
	}
})();
const SKIP_SANDBOX = !BWRAP_OK && "bwrap sandbox cannot run in this environment";

async function waitUp(url: string, child: ChildProcess, out: { text: string }): Promise<void> {
	for (let i = 0; i < 100; i++) {
		try {
			if ((await fetch(url)).ok) return;
		} catch {}
		if (child.exitCode !== null) throw new Error("child exited: " + out.text);
		await new Promise((r) => setTimeout(r, 100));
	}
	throw new Error("did not start: " + out.text);
}

before(async () => {
	const dir = mkdtempSync(join(tmpdir(), "pdw-foldren-ws-"));
	workspace = join(dir, "workspace");
	mkdirSync(workspace);
	const runnerTokenFile = join(dir, "runner_token");
	writeFileSync(runnerTokenFile, RUNNER_TOKEN + "\n");
	runner = spawn(process.execPath, ["--import", "tsx", "runner/server.ts"], {
		cwd: join(import.meta.dirname, ".."),
		env: { ...process.env, RUNNER_HOST: "127.0.0.1", RUNNER_PORT: String(RUNNER_PORT), WORKSPACE_DIR: workspace, RUNNER_TOKEN_FILE: runnerTokenFile },
		stdio: ["ignore", "pipe", "pipe"],
	});
	const routerOut = { text: "" };
	runner.stdout!.on("data", (d) => { routerOut.text += d; });
	runner.stderr!.on("data", (d) => { routerOut.text += d; });
	await waitUp(`http://127.0.0.1:${RUNNER_PORT}/healthz`, runner, routerOut);

	dataDir = join(dir, "data");
	writeFileSync(join(dir, "key"), "sk-ant-test-not-real\n");
	writeFileSync(join(dir, "token"), TOKEN + "\n");
	writeFileSync(join(dir, "master_key"), "ab".repeat(32) + "\n");
	child = spawn(process.execPath, ["--import", "tsx", "src/server.ts"], {
		cwd: join(import.meta.dirname, ".."),
		env: {
			...process.env, HOST: "127.0.0.1", PORT: String(APP_PORT), DATA_DIR: dataDir,
			ANTHROPIC_API_KEY_FILE: join(dir, "key"), APP_TOKEN_FILE: join(dir, "token"), RUNNER_TOKEN_FILE: runnerTokenFile,
			MASTER_KEY_FILE: join(dir, "master_key"), RUNNER_URL: `http://127.0.0.1:${RUNNER_PORT}`,
		},
		stdio: ["ignore", "pipe", "pipe"],
	});
	const out = { text: "" };
	child.stdout!.on("data", (d) => { out.text += d; });
	child.stderr!.on("data", (d) => { out.text += d; });
	for (let i = 0; i < 100 && !out.text.includes("listening"); i++) {
		if (child.exitCode !== null) throw new Error("server exited: " + out.text);
		await new Promise((r) => setTimeout(r, 100));
	}
	if (!out.text.includes("listening")) throw new Error("server did not listen: " + out.text);
	const r = await fetch(`${BASE}/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: TOKEN }), redirect: "manual" });
	const cookie = (r.headers.get("set-cookie") ?? "").split(";")[0];
	assert.ok(cookie, "login cookie");
	ws = new WebSocket(`ws://127.0.0.1:${APP_PORT}/ws`, { headers: { cookie, origin: BASE } });
	await new Promise<void>((resolve, reject) => { ws.on("open", () => resolve()); ws.on("error", reject); });
	ws.on("message", (d) => messages.push(JSON.parse(String(d))));
	for (let i = 0; i < 100 && !messages.some((m) => m.type === "chats"); i++) await new Promise((r) => setTimeout(r, 50));
	messages.length = 0;
});

after(() => { ws?.close(); child?.kill(); runner?.kill(); });

async function ask(payload: Record<string, unknown>, type: string): Promise<Record<string, any>> {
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

test("setup: chats exist in two folders and notes holds a file", { skip: SKIP_SANDBOX }, async () => {
	await ask({ type: "new", folder: "notes" }, "chats");
	await ask({ type: "new", folder: "other" }, "chats");
	assert.equal(existsSync(join(workspace, "notes")), true);
	writeFileSync(join(workspace, "notes", "a.txt"), "hello");
});

// PR3-4 flip (same strength): refusals now arrive as {type:"result", ok:false, error} instead of
// {type:"error", message}; bwrap-skipped locally, so this only runs (and previously failed) in CI.
test("bad, same, in-use, reserved and unknown renames are refused and change nothing", { skip: SKIP_SANDBOX }, async () => {
	const bad = await ask({ type: "folder-rename", folder: "notes", newFolder: "a/b" }, "result");
	assert.match(bad.error, /Folder must be/);
	const same = await ask({ type: "folder-rename", folder: "notes", newFolder: "notes" }, "result");
	assert.match(same.error, /same as the current name/);
	const inUse = await ask({ type: "folder-rename", folder: "notes", newFolder: "other" }, "result");
	assert.match(inUse.error, /already uses that folder name/);
	const reserved = await ask({ type: "folder-rename", folder: "notes", newFolder: "pdw-chat-123" }, "result");
	assert.match(reserved.error, /reserved/);
	const unknown = await ask({ type: "folder-rename", folder: "ghost", newFolder: "journal" }, "result");
	assert.equal(unknown.error, "No chat uses that folder.");
	assert.equal(existsSync(join(workspace, "notes")), true);
	assert.equal(readFileSync(join(workspace, "notes", "a.txt"), "utf8"), "hello");
});

test("a name taken on the runner (but by no chat) is refused and saved state is unchanged", { skip: SKIP_SANDBOX }, async () => {
	mkdirSync(join(workspace, "stray"));
	const reply = await ask({ type: "folder-rename", folder: "notes", newFolder: "stray" }, "result");
	assert.match(reply.error, /Could not rename/);
	assert.equal(existsSync(join(workspace, "notes")), true);
	// B4c flip: was a chat-folders.json text assert; now fresh backend values.
	const saved = backendFoldersFresh(dataDir);
	assert.ok(Object.values(saved).includes("notes"));
	assert.equal(Object.values(saved).includes("stray"), false);
});

test("rename without re-auth moves the files, repoints the chats and follows through", { skip: SKIP_SANDBOX }, async () => {
	const reply = await ask({ type: "folder-rename", folder: "notes", newFolder: "journal" }, "folder-renamed");
	assert.equal(reply.folder, "notes");
	assert.equal(reply.newFolder, "journal");
	assert.equal(existsSync(join(workspace, "notes")), false, "old folder gone on the runner");
	assert.equal(readFileSync(join(workspace, "journal", "a.txt"), "utf8"), "hello", "files moved with the folder");
	const list = await ask({ type: "list" }, "chats");
	const chats = list.chats as { id: number; folder: string }[];
	assert.ok(chats.some((c) => c.folder === "journal"), "a visible chat now sits in journal");
	assert.equal(chats.some((c) => c.folder === "notes"), false, "no chat left in notes");
	// B4c flip: was a chat-folders.json parse assert; now fresh backend rows.
	const saved = backendFoldersFresh(dataDir);
	assert.ok(Object.values(saved).includes("journal"));
	assert.equal(Object.values(saved).includes("notes"), false);
	// The other folder and its chat are untouched.
	assert.ok(chats.some((c) => c.folder === "other"));
});
