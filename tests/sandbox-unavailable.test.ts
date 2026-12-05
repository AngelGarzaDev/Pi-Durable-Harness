// The message a confined chat gets when bwrap is missing: it must tell the model what happened, that it cannot
// fix it from inside the chat, and what to do instead. It is only reachable when bwrap is absent, so the runner
// test skips where bwrap works (its path is covered by the message-content test below either way).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, execFileSync, type ChildProcess } from "node:child_process";
import { mkdtempSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { freePort } from "./helpers/free-port.ts";
import { SANDBOX_UNAVAILABLE_MESSAGE } from "../runner/sandbox.ts";

const bwrapOk = (() => {
	try {
		execFileSync("bwrap", ["--unshare-user", "--ro-bind", "/", "/", "--", "true"], { stdio: "ignore", timeout: 5000 });
		return true;
	} catch {
		return false;
	}
})();

test("the message says what happened, that nothing ran, what to do instead, and who can change it", () => {
	const m = SANDBOX_UNAVAILABLE_MESSAGE;
	assert.match(m, /bash did not run/, "states what happened");
	assert.match(m, /confined to its own folder/, "says the chat is restricted to its folder");
	assert.match(m, /not the whole workspace/, "says /workspace is only the folder, not the workspace");
	assert.match(m, /parent directory are not visible/, "explains why ../ and other folders fail");
	assert.match(m, /Nothing was executed and no files changed/, "says nothing ran");
	assert.match(m, /Do not retry bash/, "tells the model not to retry or work around it");
	assert.match(m, /read, write and edit tools/, "names the tools still available");
	assert.match(m, /Orchestrator/, "names the setting that fixes it");
	assert.match(m, /operator to enable the sandbox/, "names who else can fix it");
});

const TOKEN = "d".repeat(48);
const CONFINED = { folder: "alpha", orchestrator: false };
let child: ChildProcess;
let BASE = "";

before(async () => {
	if (bwrapOk) return;
	const port = await freePort();
	BASE = `http://127.0.0.1:${port}`;
	const base = realpathSync(mkdtempSync(join(tmpdir(), "pdw-sandbox-unavail-")));
	const workspace = join(base, "workspace");
	mkdirSync(join(workspace, "alpha"), { recursive: true });
	writeFileSync(join(workspace, "alpha", "mine.txt"), "x");
	const tokenFile = join(base, "runner_token");
	writeFileSync(tokenFile, TOKEN + "\n");
	child = spawn(process.execPath, ["--import", "tsx", "runner/server.ts"], {
		cwd: join(import.meta.dirname, ".."),
		env: { ...process.env, RUNNER_HOST: "127.0.0.1", RUNNER_PORT: String(port), WORKSPACE_DIR: workspace, RUNNER_TOKEN_FILE: tokenFile, BWRAP_BIN: "/nonexistent/bwrap" },
		stdio: ["ignore", "pipe", "pipe"],
	});
	for (let i = 0; i < 100; i++) {
		try {
			if ((await fetch(`${BASE}/healthz`)).ok) return;
		} catch {}
		await new Promise((r) => setTimeout(r, 100));
	}
	throw new Error("runner did not start");
});
after(() => child?.kill());

test("a confined bash with no bwrap gets the full message as its tool error", { skip: bwrapOk ? "bwrap works here, so the unavailable path is not reached" : false }, async () => {
	const res = await fetch(`${BASE}/v1/exec`, {
		method: "POST",
		headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}`, "x-confine": JSON.stringify(CONFINED) },
		body: JSON.stringify({ command: "find . -print", options: { cwd: "/workspace/alpha" } }),
	});
	const text = await res.text();
	const line = JSON.parse(text.trim().split("\n").at(-1)!);
	assert.equal(line.result.ok, false);
	assert.equal(line.result.error.code, "sandbox_unavailable");
	assert.equal(line.result.error.message, SANDBOX_UNAVAILABLE_MESSAGE);
});
