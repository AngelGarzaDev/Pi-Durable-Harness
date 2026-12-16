// Folder deletion over WebSocket, end to end: app (child process) + real runner (child process).
// Checks: refusal without re-auth, bad/unknown folder refused, success deletes the runner files, hides the
// folder's chats (history kept), drops its saved state, and a runner failure changes nothing.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync, execFileSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket } from "ws";
import { freePort } from "./helpers/free-port.ts";
import { chatStateDbPath, openChatStateBackend } from "../src/chats/chat-state-db.ts";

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
// creation, so the tests that create a chat in a folder need a sandbox that can actually run here.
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
	const dir = mkdtempSync(join(tmpdir(), "pdw-foldel-ws-"));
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
	// The app has no /healthz-style probe for readiness other than listening; wait for healthz if present, else stdout.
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
	// Drain the connection's initial view/settings/chat-list, so the first ask() cannot read a stale list.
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

test("setup: a chat can be created in a new folder and the folder exists on the runner", { skip: SKIP_SANDBOX }, async () => {
	const list = await ask({ type: "new", folder: "notes" }, "chats");
	const chats = list.chats as { id: number; folder: string }[];
	assert.ok(chats.some((c) => c.folder === "notes"), "a chat in notes");
	assert.equal(existsSync(join(workspace, "notes")), true);
});

// PR3-4 flip (same strength): request-scoped refusals now arrive as {type:"result", ok:false, error}
// instead of {type:"error", message}; this suite is bwrap-skipped locally, so the flip only bites in CI.
test("delete without re-auth is refused and nothing is deleted", { skip: SKIP_SANDBOX }, async () => {
	const reply = await ask({ type: "folder-delete", folder: "notes" }, "result");
	assert.match(reply.error, /Enter the app token again/);
	assert.equal(existsSync(join(workspace, "notes")), true);
});

test("bad and unknown folders are refused", async () => {
	const bad = await ask({ type: "folder-delete", folder: "a/b" }, "result");
	assert.match(bad.error, /Folder must be/);
	const unknown = await ask({ type: "folder-delete", folder: "ghost" }, "result");
	assert.equal(unknown.error, "No chat uses that folder.");
});

test("delete with re-auth deletes files, hides chats and drops saved state", { skip: SKIP_SANDBOX }, async () => {
	const unlocked = await ask({ type: "secrets-reauth", token: TOKEN }, "secrets");
	assert.equal(unlocked.reauthed, true);
	// Bug H setup: a live chat outside the folder (its activity stamp must survive), and the notes
	// chat's id (its activity entry must be pruned by the folder delete).
	const other = await ask({ type: "new" }, "open");
	const otherId = String(other.conversationId);
	const beforeList = await ask({ type: "list" }, "chats");
	const notesChat = (beforeList.chats as { id: number; folder: string }[]).find((c) => c.folder === "notes");
	assert.ok(notesChat, "a chat in notes exists before the delete");
	const notesId = String(notesChat.id);
	const reply = await ask({ type: "folder-delete", folder: "notes" }, "folder-deleted");
	assert.equal(reply.folder, "notes");
	assert.equal(existsSync(join(workspace, "notes")), false, "runner folder gone");
	const list = await ask({ type: "list" }, "chats");
	const chats = list.chats as { id: number; folder: string }[];
	assert.equal(chats.some((c) => c.folder === "notes"), false, "no visible chat in notes");
	const workspaceConfigsPath = join(dataDir, "workspace-configs.json");
	if (existsSync(workspaceConfigsPath)) assert.equal(readFileSync(workspaceConfigsPath, "utf8").includes("notes"), false);
	// Bug H: the folder delete prunes the deleted chat's chat-activity entry and keeps a live one's.
	// B4b flip: chat-activity lives in the chat-state backend now, not chat-activity.json.
	// B4c flip: was a chat-folders.json includes("notes") assert; now backend chatFolders values.
	const activityBackend = openChatStateBackend(chatStateDbPath(dataDir));
	try {
		assert.equal(Object.values(Object.fromEntries(activityBackend.loadKind("chatFolders"))).includes("notes"), false, "backend chatFolders no longer map any chat to notes");
		const activity = Object.fromEntries(activityBackend.loadKind("chatActivity"));
		assert.equal(activity[notesId], undefined, "the deleted folder chat's activity entry is pruned");
		assert.equal(typeof activity[otherId], "number", "a live chat's activity entry survives the folder delete");
	} finally {
		activityBackend.close();
	}
});

test("a runner failure leaves saved state unchanged", async () => {
	// Second app instance with a dead runner and a pre-seeded folder mapping.
	const port2 = await freePort();
	const dir = mkdtempSync(join(tmpdir(), "pdw-foldel-fail-"));
	const data2 = join(dir, "data");
	mkdirSync(data2, { recursive: true });
	writeFileSync(join(data2, "chat-folders.json"), JSON.stringify({ "4242": "ghost" }));
	writeFileSync(join(dir, "key"), "sk-ant-test-not-real\n");
	writeFileSync(join(dir, "token"), TOKEN + "\n");
	writeFileSync(join(dir, "master_key"), "ab".repeat(32) + "\n");
	writeFileSync(join(dir, "runner_token"), RUNNER_TOKEN + "\n");
	const child2 = spawn(process.execPath, ["--import", "tsx", "src/server.ts"], {
		cwd: join(import.meta.dirname, ".."),
		env: {
			...process.env, HOST: "127.0.0.1", PORT: String(port2), DATA_DIR: data2,
			ANTHROPIC_API_KEY_FILE: join(dir, "key"), APP_TOKEN_FILE: join(dir, "token"), RUNNER_TOKEN_FILE: join(dir, "runner_token"),
			MASTER_KEY_FILE: join(dir, "master_key"), RUNNER_URL: "http://127.0.0.1:9",
		},
		stdio: ["ignore", "pipe", "pipe"],
	});
	const out = { text: "" };
	child2.stdout!.on("data", (d) => { out.text += d; });
	child2.stderr!.on("data", (d) => { out.text += d; });
	try {
		for (let i = 0; i < 100 && !out.text.includes("listening"); i++) {
			if (child2.exitCode !== null) throw new Error("server exited: " + out.text);
			await new Promise((r) => setTimeout(r, 100));
		}
		const base2 = `http://127.0.0.1:${port2}`;
		const r = await fetch(`${base2}/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: TOKEN }), redirect: "manual" });
		const cookie = (r.headers.get("set-cookie") ?? "").split(";")[0];
		const ws2 = new WebSocket(`ws://127.0.0.1:${port2}/ws`, { headers: { cookie, origin: base2 } });
		await new Promise<void>((resolve, reject) => { ws2.on("open", () => resolve()); ws2.on("error", reject); });
		const msgs: Record<string, any>[] = [];
		ws2.on("message", (d) => msgs.push(JSON.parse(String(d))));
		const ask2 = async (payload: Record<string, unknown>, type: string) => {
			for (let i = msgs.length - 1; i >= 0; i--) if (msgs[i].type === type) msgs.splice(i, 1);
			ws2.send(JSON.stringify(payload));
			const end = Date.now() + 10_000;
			while (Date.now() < end) {
				const i = msgs.findIndex((m) => m.type === type);
				if (i >= 0) return msgs.splice(i, 1)[0];
				await new Promise((res) => setTimeout(res, 20));
			}
			throw new Error("no " + type);
		};
		const unlocked = await ask2({ type: "secrets-reauth", token: TOKEN }, "secrets");
		assert.equal(unlocked.reauthed, true);
		const reply = await ask2({ type: "folder-delete", folder: "ghost" }, "result");
		assert.equal(reply.error, "Could not delete that folder on the runner.");
		// B4c flip: folder state lives in the chat-state backend now, not chat-folders.json.
		const foldersBackend = openChatStateBackend(chatStateDbPath(data2));
		try {
			const folders = Object.fromEntries(foldersBackend.loadKind("chatFolders"));
			assert.equal(Object.values(folders).includes("ghost"), true, "state unchanged on runner failure");
		} finally {
			foldersBackend.close();
		}
		ws2.close();
	} finally {
		child2.kill();
	}
});
