// Deleting a chat end to end: the real app server (child process) over WebSocket. A deleted chat is hidden from
// the sidebar, the open socket moves to another visible chat, the main chat cannot be deleted, and the hidden set
// survives a restart. No model calls: chats are created with "new" and nothing is submitted.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket } from "ws";

const PORT = 19500 + Math.floor(Math.random() * 400);
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = "d".repeat(40);
let child: ChildProcess;
let root = "";
let dataDir = "";
let ws: WebSocket;
let messages: Record<string, any>[] = [];

function start(): Promise<ChildProcess> {
	const proc = spawn(process.execPath, ["--import", "tsx", "src/server.ts"], {
		cwd: join(import.meta.dirname, ".."),
		env: {
			...process.env, HOST: "127.0.0.1", PORT: String(PORT), DATA_DIR: dataDir,
			ANTHROPIC_API_KEY_FILE: join(root, "key"), APP_TOKEN_FILE: join(root, "token"), RUNNER_TOKEN_FILE: join(root, "runner_token"), MASTER_KEY_FILE: join(root, "master_key"), RUNNER_URL: "http://127.0.0.1:9",
		},
		stdio: ["ignore", "pipe", "pipe"],
	});
	return new Promise((resolve, reject) => {
		let out = "";
		proc.stdout!.on("data", (d) => { out += d; if (out.includes("listening")) resolve(proc); });
		proc.stderr!.on("data", (d) => { out += d; });
		proc.on("exit", () => reject(new Error("server exited: " + out)));
	});
}

async function connect(): Promise<void> {
	const r = await fetch(`${BASE}/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: TOKEN }), redirect: "manual" });
	const cookie = (r.headers.get("set-cookie") ?? "").split(";")[0];
	assert.ok(cookie, "login cookie");
	ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`, { headers: { cookie, origin: BASE } });
	await new Promise<void>((resolve, reject) => { ws.on("open", () => resolve()); ws.on("error", reject); });
	ws.on("message", (d) => messages.push(JSON.parse(String(d))));
}

before(async () => {
	root = mkdtempSync(join(tmpdir(), "pdw-delete-"));
	dataDir = join(root, "data");
	writeFileSync(join(root, "key"), "sk-ant-test-not-real\n");
	writeFileSync(join(root, "token"), TOKEN + "\n");
	writeFileSync(join(root, "runner_token"), "r".repeat(48) + "\n");
	writeFileSync(join(root, "master_key"), "ab".repeat(32) + "\n");
	child = await start();
	await connect();
});

after(() => { ws?.close(); child?.kill(); });

// Waits for the first message of a type (from messages received so far, or the next ones), removing it from the queue.
async function take(type: string, ms = 10_000): Promise<Record<string, any>> {
	const end = Date.now() + ms;
	while (Date.now() < end) {
		const i = messages.findIndex((m) => m.type === type);
		if (i >= 0) return messages.splice(i, 1)[0];
		await new Promise((r) => setTimeout(r, 20));
	}
	throw new Error("no " + type);
}

// Sends one message and waits for the reply of the given type.
// Drops messages already queued, so the reply read is the one to this request (the server also pushes unrelated lists).
async function ask(payload: Record<string, unknown>, type: string): Promise<Record<string, any>> {
	messages = [];
	ws.send(JSON.stringify(payload));
	return take(type);
}

// Sends one message and waits for a "chats" list that no longer contains absentId. The server also broadcasts
// chats lists for other events, so the first list after a delete can be a stale broadcast from the preceding
// "new" (still in flight when the queue was cleared) that still shows the deleted chat.
async function askChatsWithout(payload: Record<string, unknown>, absentId: string): Promise<Record<string, any>> {
	messages = [];
	ws.send(JSON.stringify(payload));
	for (let i = 0; i < 20; i++) {
		const list = await take("chats", 5000);
		if (!list.chats.some((c: any) => String(c.id) === String(absentId))) return list;
	}
	throw new Error("no chats list without " + absentId);
}

test("the sidebar starts with the main chat, and it says which chat is main", async () => {
	const list = await ask({ type: "list" }, "chats");
	assert.equal(list.chats.length, 1);
	assert.equal(list.mainId, list.chats[0].id);
});

test("a new chat can be deleted; it leaves the sidebar and the socket moves to the main chat", async () => {
	const created = await ask({ type: "new" }, "open");
	const newId = created.conversationId;
	const deleted = await askChatsWithout({ type: "delete", conversationId: newId }, newId);
	assert.equal(deleted.chats.some((c: any) => c.id === newId), false, "deleted chat is gone from the list");
	assert.equal(deleted.chats.length, 1);
	const moved = await take("open");
	assert.equal(moved.conversationId, deleted.mainId, "socket moved to the main chat");
});

test("the main chat cannot be deleted", async () => {
	const list = await ask({ type: "list" }, "chats");
	const err = await ask({ type: "delete", conversationId: list.mainId }, "error");
	assert.match(String(err.message), /main chat cannot be deleted/);
	assert.equal((await ask({ type: "list" }, "chats")).chats.length, 1);
});

test("a bad chat id is refused", async () => {
	const err = await ask({ type: "delete", conversationId: "../x" }, "error");
	assert.match(String(err.message), /Chat not found/);
});

test("deleting the open chat moves the socket to a visible chat", async () => {
	const created = await ask({ type: "new" }, "open");
	const list = await ask({ type: "delete", conversationId: created.conversationId }, "chats");
	const landed = await take("open");
	assert.ok(list.chats.some((c: any) => c.id === landed.conversationId), "socket is on a visible chat");
});

test("hidden chats stay hidden after a restart", async () => {
	const before = await ask({ type: "list" }, "chats");
	const hidden = JSON.parse(readFileSync(join(dataDir, "hidden-chats.json"), "utf8")) as string[];
	assert.ok(hidden.length >= 2, "two chats were hidden");
	ws.close();
	child.kill();
	await new Promise((r) => setTimeout(r, 300));
	messages = [];
	child = await start();
	await connect();
	const again = await ask({ type: "list" }, "chats");
	assert.deepEqual(again.chats.map((c: any) => c.id), before.chats.map((c: any) => c.id));
	for (const id of hidden) assert.equal(again.chats.some((c: any) => String(c.id) === id), false);
});
