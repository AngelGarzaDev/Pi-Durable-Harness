// Bug E over the wire: the real app server (child process) over WebSocket. Pressing Stop
// ({"type":"abort"}) persists an explicitStops marker row for the open chat in the chat-state
// backend, it survives a server restart, and a queued-deliver-now with nothing held is a no-op.
// No model calls: nothing is ever submitted.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket } from "ws";
import { freePort } from "./helpers/free-port.ts";
import { chatStateDbPath, openChatStateBackend } from "../src/chats/chat-state-db.ts";

const PORT = await freePort();
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = "e".repeat(40);
let child: ChildProcess;
let root = "";
let dataDir = "";
let ws: WebSocket;
let messages: Record<string, any>[] = [];
let rootId = "";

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

// Waits for a killed child to actually exit (releasing its port/SQLite) before a same-port
// respawn, instead of a fixed sleep that may be too short on a loaded CI runner. Resolves
// immediately if the child already exited; fails if it never exits within 10s.
async function waitForExit(proc: ChildProcess): Promise<void> {
	if (proc.exitCode !== null || proc.signalCode !== null) return;
	await new Promise<void>((resolve, reject) => {
		const timer = setTimeout(() => reject(new Error("server child did not exit within 10s after kill()")), 10_000);
		proc.once("exit", () => { clearTimeout(timer); resolve(); });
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
	root = mkdtempSync(join(tmpdir(), "pdw-explicit-stop-ws-"));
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

function savedStops(): Record<string, any> {
	// B3b flip: explicitStops persist as per-key SQLite backend rows now, not in settings.json, so read them via a test-opened backend.
	const backend = openChatStateBackend(chatStateDbPath(dataDir));
	try {
		return Object.fromEntries(backend.loadKind("explicitStops")) as Record<string, any>;
	} finally {
		backend.close();
	}
}

// Polls the backend until the open chat's explicitStops row reads true (the abort handler
// writes it synchronously before awaiting the abort, so this lands at once in practice).
async function waitForMarker(id: string): Promise<Record<string, any>> {
	const end = Date.now() + 10_000;
	for (;;) {
		const stops = savedStops();
		if (stops[id] === true) return stops;
		if (Date.now() > end) throw new Error(`no explicitStops[${id}] in backend: ${JSON.stringify(stops)}`);
		await new Promise((r) => setTimeout(r, 50));
	}
}

test("Stop (abort) persists an explicitStops marker row for the open chat in the backend", async () => {
	const list = await ask({ type: "list" }, "chats");
	rootId = String(list.mainId);
	assert.equal(savedStops()[rootId], undefined, "no marker before Stop");
	ws.send(JSON.stringify({ type: "abort" }));
	const stops = await waitForMarker(rootId);
	assert.equal(stops[rootId], true, "the chat-state backend gains explicitStops[<rootId>]");
});

test("the marker is still set after a server restart", async () => {
	ws.close();
	child.kill();
	await waitForExit(child);
	messages = [];
	child = await start();
	await connect();
	const again = await ask({ type: "list" }, "chats");
	assert.equal(String(again.mainId), rootId, "the same main chat after the restart");
	assert.equal(savedStops()[rootId], true, "the marker row survives the restart in the backend DB");
});

test("queued-deliver-now with nothing queued is a harmless no-op (no error, marker kept, server alive)", async () => {
	// The marker from the Stop above is set, but nothing is queued: the handler's re-check
	// (stopped AND a queued delegate report) fails, so it must quietly do nothing — in
	// particular it must not clear the marker, submit a continue, or send an error.
	messages = [];
	ws.send(JSON.stringify({ type: "queued-deliver-now" }));
	await new Promise((r) => setTimeout(r, 500));
	assert.equal(messages.some((m) => m.type === "error"), false, "no error reply for a deliver-now with nothing held");
	assert.equal(savedStops()[rootId], true, "the marker is kept: the re-check failed before any clear");
	const list = await ask({ type: "list" }, "chats");
	assert.equal(String(list.mainId), rootId, "the server is still alive and answering");
});
