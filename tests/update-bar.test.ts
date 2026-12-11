// Regression: the "A newer version ... Reload to update" bar stayed visible even when hidden.
// Cause: an inline style set display:flex, which beats the [hidden] attribute. The fix moves display into CSS
// and adds [hidden]{display:none !important}. No browser runs in tests, so this checks the served markup and CSS.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { freePort } from "./helpers/free-port.ts";

const PORT = await freePort();
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = "c".repeat(40);
let child: ChildProcess;
let html = "";
let css = "";

before(async () => {
	const dir = mkdtempSync(join(tmpdir(), "pdw-bar-"));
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
	const cookie = (r.headers.get("set-cookie") ?? "").split(";")[0];
	html = await (await fetch(`${BASE}/`, { headers: { cookie } })).text();
	css = await (await fetch(`${BASE}/app.css`, { headers: { cookie } })).text();
});

after(() => child?.kill());

test("the update bar starts hidden and has no inline display that would override hidden", () => {
	const tag = html.match(/<div id="updatebar"[^>]*>/);
	assert.ok(tag, "update bar present");
	assert.match(tag[0], /\shidden[\s>]/, "bar starts with the hidden attribute");
	assert.doesNotMatch(tag[0], /style=/, "no inline style on the bar");
});

test("CSS makes the hidden attribute win over the bar's display rule", () => {
	assert.match(css, /\[hidden\]\s*\{\s*display:\s*none\s*!important\s*;?\s*\}/);
	assert.match(css, /#updatebar\s*\{[^}]*display:\s*flex/);
});
