// WebSocket keepalive (src/server.ts): the server pings open sockets and drops ones that stop answering,
// so a reverse proxy's idle timeout does not silently kill a live tab. Runs the real server with WS_PING_MS=200.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket } from "ws";
import { freePort } from "./helpers/free-port.ts";

const PORT = await freePort();
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = "k".repeat(40);
let child: ChildProcess;
let cookie = "";

before(async () => {
	const dir = mkdtempSync(join(tmpdir(), "pdw-keepalive-"));
	writeFileSync(join(dir, "key"), "sk-ant-test-not-real\n");
	writeFileSync(join(dir, "token"), TOKEN + "\n");
	writeFileSync(join(dir, "runner_token"), "r".repeat(48) + "\n");
	writeFileSync(join(dir, "master_key"), "ab".repeat(32) + "\n");
	child = spawn(process.execPath, ["--import", "tsx", "src/server.ts"], {
		cwd: join(import.meta.dirname, ".."),
		env: {
			...process.env, HOST: "127.0.0.1", PORT: String(PORT), DATA_DIR: join(dir, "data"), WS_PING_MS: "200",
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
});

after(() => { child?.kill(); });

const open = (autoPong: boolean) =>
	new Promise<WebSocket>((resolve, reject) => {
		const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`, { headers: { cookie, origin: BASE }, autoPong });
		ws.on("open", () => resolve(ws));
		ws.on("error", reject);
	});

test("a client that answers pings stays connected well past several ping intervals", async () => {
	const ws = await open(true);
	await new Promise((r) => setTimeout(r, 1200)); // about 6 intervals
	assert.equal(ws.readyState, WebSocket.OPEN);
	ws.close();
});

test("a client that stops answering pings is dropped by the server", async () => {
	const ws = await open(false); // ws does not reply to pings
	const closed = await new Promise<boolean>((resolve) => {
		ws.on("close", () => resolve(true));
		setTimeout(() => resolve(false), 3000);
	});
	assert.equal(closed, true, "server should terminate a silent socket");
});
