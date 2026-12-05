// The hint a confined chat gets when bwrap is missing. It must name the chat's folder so the model knows its limit.
// The end-to-end check only runs where bwrap is absent (it is not reached where bwrap works).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, execFileSync, type ChildProcess } from "node:child_process";
import { mkdtempSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { freePort } from "./helpers/free-port.ts";
import { sandboxUnavailableMessage } from "../runner/sandbox.ts";

const bwrapOk = (() => {
	try {
		execFileSync("bwrap", ["--unshare-user", "--ro-bind", "/", "/", "--", "true"], { stdio: "ignore", timeout: 5000 });
		return true;
	} catch {
		return false;
	}
})();

test("the hint names the chat's folder and the fix", () => {
	const m = sandboxUnavailableMessage("alpha");
	assert.equal(m.split("\n").length, 1, "one line");
	assert.match(m, /^bash is limited to \/workspace\/alpha\./, "names the limit");
	assert.match(m, /did not run/, "says nothing ran");
	assert.match(m, /Orchestrator/, "names the fix");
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

test("a confined bash with no bwrap gets the folder hint as its tool error", { skip: bwrapOk ? "bwrap works here, so the unavailable path is not reached" : false }, async () => {
	const res = await fetch(`${BASE}/v1/exec`, {
		method: "POST",
		headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}`, "x-confine": JSON.stringify(CONFINED) },
		body: JSON.stringify({ command: "find . -print", options: { cwd: "/workspace/alpha" } }),
	});
	const line = JSON.parse((await res.text()).trim().split("\n").at(-1)!);
	assert.equal(line.result.ok, false);
	assert.equal(line.result.error.code, "sandbox_unavailable");
	assert.equal(line.result.error.message, sandboxUnavailableMessage("alpha"));
});
