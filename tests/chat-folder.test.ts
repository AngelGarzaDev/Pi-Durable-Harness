// Chat folders: the name rules (unit) and the WebSocket path against the real server, with a runner stub that
// records what the app asks it to do. A folder is created on the runner before the chat exists.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket } from "ws";
import { checkFolderName, defaultFolderFor, folderPath, isReservedFolderName, isUnfiledFolderName, loadChatFolders, saveChatFolders } from "../src/folders/chat-folder.js";
import { KEEP_GOING_PROMPT } from "../src/agent/keep-going.ts";
import { SPOKEN_RULE } from "../src/voice/spoken-rule.ts";
import { closeSharedChatStateBackend, sharedChatStateBackend } from "../src/chats/chat-state-shared.ts";
import { chatStateDbPath, openChatStateBackend } from "../src/chats/chat-state-db.ts";

// B4c flip: post-boot folder reads come from a fresh backend connection (the server child
// owns the shared one), never from chat-folders.json.
function backendFoldersFresh(dataDir: string): Record<string, string> {
	const backend = openChatStateBackend(chatStateDbPath(dataDir));
	try {
		return Object.fromEntries(backend.loadKind("chatFolders")) as Record<string, string>;
	} finally {
		backend.close();
	}
}
import { freePort } from "./helpers/free-port.ts";

test("folder names: plain single names only", () => {
	for (const ok of ["notes", "my-project", "a.b_c", "2026", "A1", "pdw-chat", "pdw-chats-7"]) assert.equal(checkFolderName(ok), undefined, ok);
	for (const bad of ["", ".", "..", "a/b", "../x", "x..y", "-start", ".hidden", "sp ace", "a".repeat(65), 5]) assert.ok(checkFolderName(bad), String(bad));
	// Private folder names (pdw-chat-<id>) are reserved and refused as user folders.
	assert.ok(checkFolderName("pdw-chat-7"));
	assert.ok(checkFolderName("pdw-chat-123"));
	assert.match(checkFolderName("pdw-chat-7")!, /reserved|private/);
	// Unfiled folder names (chat-<digits>) are reserved too: the deterministic folder of a folderless chat.
	assert.ok(checkFolderName("chat-7"));
	assert.ok(checkFolderName("chat-123"));
	assert.match(checkFolderName("chat-7")!, /reserved|private/);
	assert.equal(folderPath("notes"), "/workspace/notes");
});

test("folder map: save and load round-trip; bad entries dropped", () => {
	const dir = mkdtempSync(join(tmpdir(), "pdw-folder-"));
	// B4c flip: bad legacy entries are dropped by the migration seed (loadChatFoldersLegacy
	// cleaner) before the backend seals; round-trips go through the backend kind.
	writeFileSync(join(dir, "chat-folders.json"), JSON.stringify({ "3": "notes", "4": "../etc", "5": 7 }));
	try {
		const backend = sharedChatStateBackend(dir);
		assert.deepEqual(loadChatFolders(dir, backend), { "3": "notes" }, "migrated legacy bad entries dropped");
		saveChatFolders(dir, { "3": "notes" }, backend);
		assert.deepEqual(loadChatFolders(dir, backend), { "3": "notes" });
		assert.deepEqual(backend.loadKind("chatFolders"), new Map<string, unknown>([["3", "notes"]]));
	} finally {
		closeSharedChatStateBackend(dir);
	}
});

test("defaultFolderFor / isUnfiledFolderName / isReservedFolderName", () => {
	assert.equal(defaultFolderFor(7), "chat-7");
	assert.equal(defaultFolderFor("7"), "chat-7");
	assert.equal(defaultFolderFor("abc"), "abc");
	assert.equal(isUnfiledFolderName("chat-7"), true);
	assert.equal(isUnfiledFolderName("chat-123"), true);
	assert.equal(isUnfiledFolderName("pdw-chat-7"), false);
	assert.equal(isUnfiledFolderName("notes"), false);
	assert.equal(isUnfiledFolderName("chat-"), false);
	assert.equal(isReservedFolderName("chat-7"), true);
	assert.equal(isReservedFolderName("pdw-chat-7"), true);
	assert.equal(isReservedFolderName("notes"), false);
	assert.equal(isReservedFolderName(""), false);
});

test("folder map: \"\" keys/values and pdw-chat-<id> values are dropped on load; chat-<id> values kept", () => {
	const dir = mkdtempSync(join(tmpdir(), "pdw-folder-"));
	writeFileSync(join(dir, "chat-folders.json"), JSON.stringify({ "3": "notes", "4": "pdw-chat-4", "5": "", "": "notes", "6": "chat-6" }));
	// B4c flip: the seeded legacy file is read by migration (Legacy loader), then served from backend.
	try {
		const backend = sharedChatStateBackend(dir);
		assert.deepEqual(loadChatFolders(dir, backend), { "3": "notes", "6": "chat-6" });
	} finally {
		closeSharedChatStateBackend(dir);
	}
});

test("folder map: save strips \"\" and pdw-chat-<id> entries before writing", () => {
	const dir = mkdtempSync(join(tmpdir(), "pdw-folder-"));
	try {
		const backend = sharedChatStateBackend(dir);
		saveChatFolders(dir, { "1": "", "2": "pdw-chat-2", "3": "notes", "4": "chat-4" }, backend);
		// B4c flip: was a chat-folders.json parse assert; save now replaceKinds the backend.
		assert.deepEqual(backend.loadKind("chatFolders"), new Map<string, unknown>([["3", "notes"], ["4", "chat-4"]]));
		assert.deepEqual(loadChatFolders(dir, backend), { "3": "notes", "4": "chat-4" });
		assert.equal(existsSync(join(dir, "chat-folders.json")), false, "no legacy file written");
	} finally {
		closeSharedChatStateBackend(dir);
	}
});

const PORT = await freePort();
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = "f".repeat(40);
let child: ChildProcess;
let runner: Server;
let runnerCalls: { command: unknown; cwd: unknown }[] = [];
let runnerFail = false;
const runnerWrites: { path: string; text: string }[] = []; // writeFile calls seen by the runner stub
let agentsText: string | null = null; // the folder's AGENTS.md on the stub runner; null = no file
let cookie = "";
let ws: WebSocket;
let dataDir = "";
const messages: Record<string, any>[] = [];

// Minimal runner: answers /v1/exec with one JSON line stream (the shape the app's RemoteExecutionEnv reads).
function runnerHandler(req: IncomingMessage, res: import("node:http").ServerResponse) {
	let body = "";
	req.on("data", (c) => (body += c));
	req.on("end", () => {
		if (req.url === "/v1/exec") {
			const parsed = JSON.parse(body);
			runnerCalls.push({ command: parsed.command, cwd: parsed.options?.cwd });
			const cmd = parsed.command as string[];
			if (cmd[0] === "test" || cmd[0] === "cat") {
				res.writeHead(200, { "content-type": "application/x-ndjson" });
				if (cmd[0] === "cat" && agentsText !== null) res.write(JSON.stringify({ t: "out", text: agentsText, info: {} }) + "\n");
				const exitCode = agentsText === null ? 1 : 0;
				res.end(JSON.stringify({ t: "done", result: { ok: true, value: { exitCode } } }) + "\n");
				return;
			}
			res.writeHead(200, { "content-type": "application/x-ndjson" });
			res.end(JSON.stringify({ t: "done", result: runnerFail ? { ok: false, error: { name: "FileError", code: "io", message: "fail" } } : { ok: true, value: { exitCode: 0 } } }) + "\n");
			return;
		}
		if (req.url === "/v1/call") {
			const parsed = JSON.parse(body);
			if (parsed.method === "writeFile") {
				runnerWrites.push({ path: parsed.args[0], text: String(parsed.args[1]) });
				res.writeHead(200, { "content-type": "application/json" });
				res.end(JSON.stringify({ ok: true, value: undefined }));
				return;
			}
		}
		res.writeHead(404).end();
	});
}

before(async () => {
	runner = createServer(runnerHandler);
	await new Promise<void>((r) => runner.listen(0, "127.0.0.1", () => r()));
	const runnerPort = (runner.address() as { port: number }).port;
	dataDir = mkdtempSync(join(tmpdir(), "pdw-folder-ws-"));
	writeFileSync(join(dataDir, "key"), "sk-ant-test-not-real\n");
	writeFileSync(join(dataDir, "token"), TOKEN + "\n");
	writeFileSync(join(dataDir, "runner_token"), "r".repeat(48) + "\n");
	writeFileSync(join(dataDir, "master_key"), "ab".repeat(32) + "\n");
	child = spawn(process.execPath, ["--import", "tsx", "src/server.ts"], {
		cwd: join(import.meta.dirname, ".."),
		env: {
			...process.env, HOST: "127.0.0.1", PORT: String(PORT), DATA_DIR: join(dataDir, "data"),
			ANTHROPIC_API_KEY_FILE: join(dataDir, "key"), APP_TOKEN_FILE: join(dataDir, "token"), RUNNER_TOKEN_FILE: join(dataDir, "runner_token"), MASTER_KEY_FILE: join(dataDir, "master_key"),
			RUNNER_URL: `http://127.0.0.1:${runnerPort}`,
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
	cookie = (r.headers.get("set-cookie") ?? "").split(";")[0];
	ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`, { headers: { cookie, origin: BASE } });
	await new Promise<void>((resolve, reject) => { ws.on("open", () => resolve()); ws.on("error", reject); });
	ws.on("message", (d) => messages.push(JSON.parse(String(d))));
	// Wait for the root chat's own "open" so it cannot land after a test has started.
	for (let end = Date.now() + 15_000; !messages.some((m) => m.type === "open") && Date.now() < end; ) await new Promise((r) => setTimeout(r, 20));
	messages.length = 0;
});

after(() => { ws?.close(); child?.kill(); runner?.close(); });

// Sends a message and waits for the first reply of the given type, after the messages already received.
async function ask(payload: Record<string, unknown>, type: string): Promise<Record<string, any>> {
	messages.length = 0;
	ws.send(JSON.stringify(payload));
	const end = Date.now() + 15_000;
	while (Date.now() < end) {
		const i = messages.findIndex((m) => m.type === type);
		if (i >= 0) return messages[i];
		await new Promise((r) => setTimeout(r, 20));
	}
	throw new Error("no " + type);
}

test("a new chat with a folder creates it on the runner and opens in it", async () => {
	runnerCalls = [];
	const opened = await ask({ type: "new", folder: "notes" }, "open");
	assert.equal(opened.folder, "notes");
	assert.deepEqual(runnerCalls[0], { command: ["mkdir", "-p", "--", "notes"], cwd: "/workspace" }); // then the AGENTS.md probe, which is not a change
	// The pre-existing folderless main chat (id 1) is assigned its deterministic chat-1 folder.
	// B4c flip: was loadChatFolders over the legacy file; now a fresh backend read.
	assert.deepEqual(backendFoldersFresh(join(dataDir, "data")), { "1": "chat-1", [String(opened.conversationId)]: "notes" });
});

test("a bad folder name is refused and nothing is created", async () => {
	runnerCalls = [];
	const reply = await ask({ type: "new", folder: "../etc" }, "result");
	assert.match(reply.error, /Folder must be/);
	assert.equal(runnerCalls.length, 0);
});

test("a runner failure leaves no chat behind", async () => {
	runnerCalls = [];
	runnerFail = true;
	try {
		const reply = await ask({ type: "new", folder: "broken" }, "result");
		assert.equal(reply.error, "Could not create that folder on the runner.");
	} finally {
		runnerFail = false;
	}
	assert.equal(runnerCalls.length, 1);
});

test("a chat without a folder opens in its deterministic chat-<id> folder", async () => {
	const opened = await ask({ type: "new" }, "open");
	assert.equal(opened.folder, `chat-${opened.conversationId}`);
});

test("the folder map in the backend is what the app loaded", () => {
	// B4c flip: was a chat-folders.json includes("notes") file assert; now backend values.
	assert.ok(Object.values(backendFoldersFresh(join(dataDir, "data"))).includes("notes"));
});

// Single source: a folder's AGENTS.md is read for the model, never copied into the chat's own box.
test("a new chat in a folder with AGENTS.md: the model gets the file, the chat box stays empty", async () => {
	agentsText = "Use tabs.\nRun npm test.";
	try {
		const opened = await ask({ type: "new", folder: "withagents" }, "open");
		assert.equal(opened.instructions, "");
		assert.match(opened.modelInstructions, /Instructions from the person[^\n]*:\nUse tabs\.\nRun npm test\.(?:\n\n[\s\S]*)?$/);
		assert.ok(opened.modelInstructions.includes(KEEP_GOING_PROMPT), "keep-going prompt follows the folder rules by default");
		assert.ok(opened.modelInstructions.endsWith(SPOKEN_RULE), "the unconditional spoken rule ends the instructions (V0-3)");
	} finally {
		agentsText = null;
	}
});

test("a new chat in a folder without AGENTS.md has empty instructions", async () => {
	agentsText = null;
	const opened = await ask({ type: "new", folder: "noagents" }, "open");
	assert.equal(opened.instructions, "");
	assert.equal(opened.modelInstructions.includes("Instructions from the person"), false);
});

test("the folder rules reach the model without the chat's own note being copied in", async () => {
	agentsText = "Folder rule.";
	try {
		const opened = await ask({ type: "new", folder: "ownnote" }, "open");
		assert.match(opened.modelInstructions, /:\nFolder rule\.(?:\n\n[\s\S]*)?$/);
		assert.ok(opened.modelInstructions.includes(KEEP_GOING_PROMPT), "keep-going prompt follows the folder rules by default");
		assert.ok(opened.modelInstructions.endsWith(SPOKEN_RULE), "the unconditional spoken rule ends the instructions (V0-3)");
		await ask({ type: "chat-instructions", text: "My own note." }, "chat-instructions");
		const reopened = await ask({ type: "chat-instructions", text: "My own note." }, "chat-instructions");
		assert.equal(reopened.instructions, "My own note.");
	} finally {
		agentsText = null;
	}
});

test("an AGENTS.md past the old 8000-character cap reaches the model in full (no limit)", async () => {
	agentsText = "x".repeat(9000);
	try {
		const opened = await ask({ type: "new", folder: "toolong" }, "open");
		assert.equal(opened.folder, "toolong");
		assert.ok(opened.modelInstructions.includes("x".repeat(9000)), "the whole file is in the model instructions");
	} finally {
		agentsText = null;
	}
});

// Workspace location: a new chat in a folder without AGENTS.md gets one that names the location; an existing file is kept.
test("a new chat in a folder without AGENTS.md creates it with the workspace location", async () => {
	agentsText = null;
	runnerCalls = [];
	const opened = await ask({ type: "new", folder: "autofill" }, "open");
	assert.equal(opened.folder, "autofill");
	const write = runnerWrites.find((w) => w.path === "/workspace/autofill/AGENTS.md");
	assert.ok(write, "AGENTS.md was written");
	assert.match(write.text, /Your workspace for this chat is \/workspace\/autofill\./);
	assert.match(opened.modelInstructions, /Your workspace for this chat is \/workspace\/autofill\./);
});

test("a folder that already has AGENTS.md keeps its file (no write)", async () => {
	agentsText = "Keep me.";
	runnerWrites.length = 0;
	try {
		await ask({ type: "new", folder: "keepfile" }, "open");
		assert.equal(runnerWrites.some((w) => w.path === "/workspace/keepfile/AGENTS.md"), false);
	} finally {
		agentsText = null;
	}
});

test("a chat with no folder gets its chat-<id> folder as its location", async () => {
	const opened = await ask({ type: "new" }, "open");
	assert.match(opened.modelInstructions, new RegExp(`Your workspace for this chat is /workspace/chat-${opened.conversationId}\\.`));
});
