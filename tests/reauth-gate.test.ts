// Re-authentication gate (audit fix): every change to remote access, keys, voice API keys and MCP servers needs the app
// token again within 5 minutes. Without it the WS replies with a refusal carrying reauth:true and nothing changes.
// Re-entering the token wrongly 5 times in a row locks the address for 15 minutes. Uses the real app.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket } from "ws";
import { freePort } from "./helpers/free-port.ts";

const TOKEN = "g".repeat(40);

type App = { child: ChildProcess; ws: WebSocket; messages: Record<string, any>[]; base: string };

async function startApp(): Promise<App> {
	const port = await freePort();
	const dir = mkdtempSync(join(tmpdir(), "pdw-reauth-"));
	writeFileSync(join(dir, "key"), "sk-ant-test-not-real\n");
	writeFileSync(join(dir, "token"), TOKEN + "\n");
	writeFileSync(join(dir, "runner_token"), "r".repeat(48) + "\n");
	writeFileSync(join(dir, "master_key"), "ab".repeat(32) + "\n");
	const child = spawn(process.execPath, ["--import", "tsx", "src/server.ts"], {
		cwd: join(import.meta.dirname, ".."),
		env: {
			...process.env, HOST: "127.0.0.1", PORT: String(port), DATA_DIR: join(dir, "data"),
			ANTHROPIC_API_KEY_FILE: join(dir, "key"), APP_TOKEN_FILE: join(dir, "token"), RUNNER_TOKEN_FILE: join(dir, "runner_token"), MASTER_KEY_FILE: join(dir, "master_key"), RUNNER_URL: "http://127.0.0.1:9",
			AUDIO_URL: "", AUDIO_TTS_URL: "", AUDIO_STT_URL: "",
		},
		stdio: ["ignore", "pipe", "pipe"],
	});
	await new Promise<void>((resolve, reject) => {
		let out = "";
		child.stdout!.on("data", (d) => { out += d; if (out.includes("listening")) resolve(); });
		child.stderr!.on("data", (d) => { out += d; });
		child.on("exit", () => reject(new Error("server exited: " + out)));
	});
	const base = `http://127.0.0.1:${port}`;
	const r = await fetch(`${base}/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: TOKEN }), redirect: "manual" });
	const cookie = (r.headers.get("set-cookie") ?? "").split(";")[0];
	const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { cookie, origin: base } });
	// Attach the message listener before awaiting "open" (BUG-24): the server
	// sends its initial settings in the same tick as the connection opens, so
	// a listener attached after the await can miss it and every waitFor times out.
	const messages: Record<string, any>[] = [];
	ws.on("message", (d) => messages.push(JSON.parse(String(d))));
	await new Promise<void>((resolve, reject) => { ws.on("open", () => resolve()); ws.on("error", reject); });
	return { child, ws, messages, base };
}

// Waits for the next reply of the given type (replies are removed as they are read).
async function waitFor(messages: Record<string, any>[], type: string): Promise<Record<string, any>> {
	const end = Date.now() + 30_000;
	while (Date.now() < end) {
		const i = messages.findIndex((m) => m.type === type);
		if (i >= 0) return messages.splice(i, 1)[0] as Record<string, any>;
		await new Promise((r) => setTimeout(r, 20));
	}
	throw new Error("no " + type);
}

// Sends one message and returns the error reply it gets. Earlier replies are dropped first.
async function errorFor(app: App, msg: object): Promise<Record<string, any>> {
	app.messages.length = 0;
	app.ws.send(JSON.stringify(msg));
	return waitFor(app.messages, "error");
}

const GATED: object[] = [
	{ type: "git-remote", url: "https://github.com/owner/repo.git" },
	{ type: "auth-set", key: "sk-ant-api03-" + "x".repeat(40) },
	{ type: "auth-clear" },
	{ type: "api-key-create", label: "gate test" },
	{ type: "api-key-revoke", id: "nope" },
	{ type: "portal-scan", host: "127.0.0.1", port: 22 },
	{ type: "mcp-add", name: "gate", config: { url: "https://example.com/mcp" } },
	{ type: "mcp-remove", name: "gate" },
	{ type: "audio-url", ttsUrl: "http://127.0.0.1:8085", sttUrl: "http://127.0.0.1:8086" },
];

let app: App;
let limited: App;

before(async () => {
	app = await startApp();
	limited = await startApp();
	await waitFor(app.messages, "settings");
	await waitFor(limited.messages, "settings");
});

after(() => { app?.ws.close(); app?.child.kill(); limited?.ws.close(); limited?.child.kill(); });

test("each change needs the app token again: refused with reauth:true", async () => {
	for (const msg of GATED) {
		const err = await errorFor(app, msg);
		assert.equal(err.reauth, true, (msg as { type: string }).type);
		assert.match(err.message, /^Enter the app token again to /);
	}
});

test("refused changes leave nothing behind: no voice key was created", async () => {
	app.messages.length = 0;
	app.ws.send(JSON.stringify({ type: "api-keys-get" }));
	const keys = await waitFor(app.messages, "api-keys");
	assert.deepEqual(keys.keys, []);
});

test("after the token is re-entered, the gated change goes through", async () => {
	app.messages.length = 0;
	app.ws.send(JSON.stringify({ type: "secrets-reauth", token: TOKEN }));
	const s = await waitFor(app.messages, "secrets");
	assert.equal(s.reauthed, true);
	assert.ok(s.reauthLeftMs > 0 && s.reauthLeftMs <= 5 * 60_000, "the time left is sent (not a clock time) so the page can count down");
	app.messages.length = 0;
	app.ws.send(JSON.stringify({ type: "api-key-create", label: "gate ok" }));
	const created = await waitFor(app.messages, "api-key-created");
	assert.equal(created.record.label, "gate ok");
});

test("wrong re-entries are limited: the sixth try in a row is refused without checking the token", async () => {
	for (let i = 0; i < 5; i++) {
		const err = await errorFor(limited, { type: "secrets-reauth", token: "wrong-" + i });
		assert.equal(err.message, "That is not the app token.");
	}
	const locked = await errorFor(limited, { type: "secrets-reauth", token: TOKEN });
	assert.match(locked.message, /^Too many tries\. Wait \d+ seconds/);
	const still = await errorFor(limited, { type: "api-key-create", label: "nope" });
	assert.equal(still.reauth, true, "the right token is refused while locked, so the lock holds");
});
