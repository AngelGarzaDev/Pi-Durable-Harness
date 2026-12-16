// Per-chat model over the WebSocket: set (echo + persisted), invalid (refused, nothing saved),
// and empty clears. Runs the real app server (trimmed clone of chat-instructions-ws).
// Fork copying is pinned in tests/chat-model.test.ts instead: a fresh spawned chat's view has no
// entries to fork from without submitting a message through a live model.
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
const TOKEN = "c".repeat(40);
// The spawned server's default model (its config default); the chat override below differs from it.
const DEFAULT_MODEL = { provider: "anthropic", modelId: "claude-haiku-5-5" };
const CHAT_MODEL = { provider: "openai", modelId: "gpt-4.1" };
let child: ChildProcess;
let dataDir = "";
let ws: WebSocket;
let rootChatId = "";
const messages: Record<string, any>[] = [];

before(async () => {
	const dir = mkdtempSync(join(tmpdir(), "pdw-chatmodel-ws-"));
	dataDir = join(dir, "data");
	writeFileSync(join(dir, "key"), "sk-ant-test-not-real\n");
	writeFileSync(join(dir, "token"), TOKEN + "\n");
	writeFileSync(join(dir, "runner_token"), "r".repeat(48) + "\n");
	writeFileSync(join(dir, "master_key"), "ab".repeat(32) + "\n");
	child = spawn(process.execPath, ["--import", "tsx", "src/server.ts"], {
		cwd: join(import.meta.dirname, ".."),
		env: {
			...process.env, HOST: "127.0.0.1", PORT: String(PORT), DATA_DIR: dataDir, ANTHROPIC_MODEL: DEFAULT_MODEL.modelId,
			ANTHROPIC_API_KEY_FILE: join(dir, "key"), APP_TOKEN_FILE: join(dir, "token"), RUNNER_TOKEN_FILE: join(dir, "runner_token"), MASTER_KEY_FILE: join(dir, "master_key"), RUNNER_URL: "http://127.0.0.1:9",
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
	for (let end = Date.now() + 15_000; !messages.some((m) => m.type === "open") && Date.now() < end; ) await new Promise((r) => setTimeout(r, 20));
	const opened = messages.find((m) => m.type === "open");
	assert.ok(opened, "the root chat opens on connect");
	rootChatId = String(opened!.conversationId);
});

after(() => { ws?.close(); child?.kill(); });

// Sends one message and waits for the first reply of the given type sent after it.
async function ask(payload: Record<string, unknown>, type: string): Promise<Record<string, any>> {
	const start = messages.length;
	ws.send(JSON.stringify(payload));
	const end = Date.now() + 15_000;
	while (Date.now() < end) {
		const i = messages.findIndex((m, idx) => idx >= start && m.type === type);
		if (i >= 0) return messages[i]!;
		await new Promise((r) => setTimeout(r, 20));
	}
	throw new Error("no " + type);
}

function savedChatModels(): Record<string, any> {
	// B3a flip: chatModels persist as per-key SQLite backend rows now, not in settings.json, so read them via a test-opened backend.
	const backend = openChatStateBackend(chatStateDbPath(dataDir));
	try {
		return Object.fromEntries(backend.loadKind("chatModels")) as Record<string, any>;
	} finally {
		backend.close();
	}
}

test("setting a valid model echoes the effective model with its default, and persists per chat", async () => {
	const reply = await ask({ type: "chatmodel", ...CHAT_MODEL }, "chatmodel");
	assert.equal(String(reply.conversationId), rootChatId);
	assert.equal(reply.model.provider, CHAT_MODEL.provider);
	assert.equal(reply.model.modelId, CHAT_MODEL.modelId);
	assert.deepEqual(reply.model.default, DEFAULT_MODEL, "the nested default is the inherited (folder>global) model");
	assert.deepEqual(savedChatModels()[rootChatId], CHAT_MODEL, "the backend carries the chat's entry");
});

test("an invalid model or provider is refused and nothing is persisted", async () => {
	const badModel = await ask({ type: "chatmodel", provider: "anthropic", modelId: "no-such-model-xyz" }, "result");
	assert.equal(badModel.error, "Unknown model.");
	assert.deepEqual(savedChatModels()[rootChatId], CHAT_MODEL, "the saved entry is untouched");
	const badProvider = await ask({ type: "chatmodel", provider: "bogus", modelId: CHAT_MODEL.modelId }, "result");
	assert.equal(badProvider.error, "Unknown model.");
	assert.deepEqual(savedChatModels()[rootChatId], CHAT_MODEL, "the saved entry is still untouched");
});

test("an empty modelId clears the entry, and the echo falls back to the default model", async () => {
	const reply = await ask({ type: "chatmodel", modelId: "" }, "chatmodel");
	assert.deepEqual({ provider: reply.model.provider, modelId: reply.model.modelId }, DEFAULT_MODEL);
	assert.equal(rootChatId in savedChatModels(), false, "the chat's row is deleted from the backend");
});

