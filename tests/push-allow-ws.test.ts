// Allow always over the WebSocket (src/server.ts push-allow-set): every open socket on the same chat gets the new
// state, including the refusal resend, so a second tab does not keep a stale checkbox. Runs the real app server.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket } from "ws";
import { loadAllowances } from "../src/git/push-allowlist.ts";
import { loadWorkspaceConfigs } from "../src/folders/workspace-config.ts";
import { freePort } from "./helpers/free-port.ts";

const PORT = await freePort();
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = "p".repeat(40);
let child: ChildProcess;
let cookie = "";
let dataDir = "";

before(async () => {
	const dir = mkdtempSync(join(tmpdir(), "pdw-push-allow-ws-"));
	// A legacy per-chat allowance from before the folder level: startup must migrate it to the chat's folder
	// (here a folderless chat's deterministic chat-<id> folder) and clear the legacy file.
	mkdirSync(join(dir, "data"), { recursive: true });
	dataDir = join(dir, "data");
	writeFileSync(join(dir, "data", "push-allow.json"), JSON.stringify({ "424242": true }));
	writeFileSync(join(dir, "key"), "sk-ant-test-not-real\n");
	writeFileSync(join(dir, "token"), TOKEN + "\n");
	writeFileSync(join(dir, "runner_token"), "r".repeat(48) + "\n");
	writeFileSync(join(dir, "master_key"), "ab".repeat(32) + "\n");
	child = spawn(process.execPath, ["--import", "tsx", "src/server.ts"], {
		cwd: join(import.meta.dirname, ".."),
		env: {
			...process.env, HOST: "127.0.0.1", PORT: String(PORT), DATA_DIR: join(dir, "data"),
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
	cookie = (r.headers.get("set-cookie") ?? "").split(";")[0];
	assert.ok(cookie, "login cookie");
});

after(() => { child?.kill(); });

type Socket = { ws: WebSocket; messages: Record<string, any>[] };

// Opens a socket on the main chat (the default) and records everything it receives.
async function open(): Promise<Socket> {
	const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`, { headers: { cookie, origin: BASE } });
	const messages: Record<string, any>[] = [];
	ws.on("message", (d) => messages.push(JSON.parse(String(d))));
	await new Promise<void>((resolve, reject) => { ws.on("open", () => resolve()); ws.on("error", reject); });
	// Wait for the initial "open" frame so the socket has joined its chat.
	await waitFor(() => messages.find((m) => m.type === "open"));
	return { ws, messages };
}

async function waitFor<T>(read: () => T | undefined, ms = 10_000): Promise<T> {
	const end = Date.now() + ms;
	for (;;) {
		const v = read();
		if (v !== undefined) return v;
		if (Date.now() > end) throw new Error("timed out");
		await new Promise((r) => setTimeout(r, 20));
	}
}

test("a change to a chat's Allow always reaches every open tab on that chat, and a refusal resets them all", async () => {
	const a = await open(); // will be re-authenticated
	const b = await open(); // not re-authenticated: its change is refused
	try {
		const conversationId = a.messages.find((m) => m.type === "open").conversationId;

		// Refused on b: both tabs get the saved state (off) and b gets the error.
		// The error carries reauth:true (like every other gated change) so the browser shows the unlock prompt.
		b.ws.send(JSON.stringify({ type: "push-allow-set", on: true }));
		const refusal = await waitFor(() => b.messages.find((m) => m.type === "result"));
		assert.deepEqual(refusal, { type: "result", ok: false, reauth: true, error: "Enter the app token again to change push permissions." });
		for (const s of [a, b]) {
			const allow = await waitFor(() => s.messages.find((m) => m.type === "push-allow"));
			assert.deepEqual(allow, { type: "push-allow", conversationId: String(conversationId), on: false });
			s.messages.length = 0;
		}

		// a re-enters the app token, then turns it on: both tabs see on.
		a.ws.send(JSON.stringify({ type: "secrets-reauth", token: TOKEN }));
		await waitFor(() => a.messages.find((m) => m.type === "secrets"));
		a.ws.send(JSON.stringify({ type: "push-allow-set", on: true }));
		for (const s of [a, b]) {
			const allow = await waitFor(() => s.messages.find((m) => m.type === "push-allow"));
			assert.deepEqual(allow, { type: "push-allow", conversationId: String(conversationId), on: true });
		}
	} finally {
		a.ws.close();
		b.ws.close();
	}
});

test("startup migrated the legacy per-chat allowance into its folder setting and cleared the legacy file", () => {
	assert.equal(loadWorkspaceConfigs(dataDir)["chat-424242"]?.pushWithoutAsking, true, "folderless chat migrated to its chat-<id> folder");
	assert.deepEqual(loadAllowances(dataDir), {}, "legacy file cleared after migration");
});
