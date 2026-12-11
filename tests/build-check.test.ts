// Stale-page check: the served index.html carries the server's build id in <meta name="pdw-build">, and the WebSocket
// "build-status" reply carries the same id. A page whose id differs from the server's shows the "reload" bar.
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
const TOKEN = "b".repeat(40);
let child: ChildProcess;
let cookie = "";

before(async () => {
	const dir = mkdtempSync(join(tmpdir(), "pdw-build-"));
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
});

after(() => child?.kill());

test("index.html carries a real build id, not the placeholder", async () => {
	const html = await (await fetch(`${BASE}/`, { headers: { cookie } })).text();
	const m = html.match(/<meta name="pdw-build" content="([^"]*)">/);
	assert.ok(m, "meta tag present");
	assert.match(m[1], /^[0-9a-f]{12}$/);
});

test("the WebSocket build-status reply matches the page's build id", async () => {
	const html = await (await fetch(`${BASE}/`, { headers: { cookie } })).text();
	const pageId = html.match(/name="pdw-build" content="([^"]*)"/)![1];
	const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`, { headers: { cookie, origin: BASE } });
	await new Promise<void>((resolve, reject) => { ws.on("open", () => resolve()); ws.on("error", reject); });
	const reply = await new Promise<Record<string, unknown>>((resolve, reject) => {
		const timer = setTimeout(() => reject(new Error("no build reply")), 10_000);
		ws.on("message", (d) => {
			const msg = JSON.parse(String(d));
			if (msg.type === "build") { clearTimeout(timer); resolve(msg); }
		});
		ws.send(JSON.stringify({ type: "build-status" }));
	});
	ws.close();
	assert.equal(reply.id, pageId);
});
