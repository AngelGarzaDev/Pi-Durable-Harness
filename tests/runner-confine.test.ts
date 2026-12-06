// Starts the real runner and checks that the x-confine scope limits file operations and exec cwd per chat.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { freePort } from "./helpers/free-port.ts";
import { execFileSync } from "node:child_process";

// Real bubblewrap is needed for the sandboxed exec test; it skips with a message where bwrap cannot run.
const bwrapOk = (() => {
	try {
		execFileSync("bwrap", ["--unshare-user", "--ro-bind", "/", "/", "--", "true"], { stdio: "ignore", timeout: 5000 });
		return true;
	} catch {
		return false;
	}
})();

const TOKEN = "c".repeat(48);
const PORT = await freePort();
const BASE = `http://127.0.0.1:${PORT}`;
const ALPHA = { folder: "alpha", orchestrator: false };
const ORCH = { folder: "alpha", orchestrator: true };
let child: ChildProcess;

before(async () => {
	const base = realpathSync(mkdtempSync(join(tmpdir(), "pdw-runner-confine-")));
	const workspace = join(base, "workspace");
	mkdirSync(join(workspace, "alpha"), { recursive: true });
	mkdirSync(join(workspace, "beta"));
	writeFileSync(join(workspace, "notes.txt"), "parent-note");
	writeFileSync(join(workspace, "alpha", "mine.txt"), "alpha-own");
	writeFileSync(join(workspace, "beta", "theirs.txt"), "beta-secret");
	const tokenFile = join(base, "runner_token");
	writeFileSync(tokenFile, TOKEN + "\n");
	child = spawn(process.execPath, ["--import", "tsx", "runner/server.ts"], {
		cwd: join(import.meta.dirname, ".."),
		env: { ...process.env, RUNNER_HOST: "127.0.0.1", RUNNER_PORT: String(PORT), WORKSPACE_DIR: workspace, RUNNER_TOKEN_FILE: tokenFile },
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

// scope: a JSON object for x-confine, or undefined for no header (the old behaviour).
const call = (body: unknown, scope?: unknown, raw?: string) =>
	fetch(`${BASE}/v1/call`, {
		method: "POST",
		headers: {
			"content-type": "application/json",
			authorization: `Bearer ${TOKEN}`,
			...(scope !== undefined ? { "x-confine": JSON.stringify(scope) } : {}),
			...(raw !== undefined ? { "x-confine": raw } : {}),
		},
		body: JSON.stringify(body),
	});
const read = (path: string, scope?: unknown) =>
	call({ method: "readTextFile", args: [path] }, scope).then(async (r) => ({ status: r.status, body: (await r.json()) as any }));

test("a confined chat reads its own folder", async () => {
	const r = await read("/workspace/alpha/mine.txt", ALPHA);
	assert.equal(r.body.ok, true);
	assert.equal(r.body.value, "alpha-own");
});

test("a confined chat cannot read the parent workspace or a sibling folder", async () => {
	assert.equal((await read("/workspace/notes.txt", ALPHA)).body.ok, false, "parent file");
	assert.equal((await read("/workspace/beta/theirs.txt", ALPHA)).body.ok, false, "sibling folder");
	assert.equal((await read("/workspace/alpha/../notes.txt", ALPHA)).body.ok, false, "dotdot escape");
});

test("an orchestrator reads the parent and sibling folders", async () => {
	assert.equal((await read("/workspace/notes.txt", ORCH)).body.value, "parent-note");
	assert.equal((await read("/workspace/beta/theirs.txt", ORCH)).body.value, "beta-secret");
});

test("a request with no scope keeps the workspace-wide behaviour", async () => {
	assert.equal((await read("/workspace/beta/theirs.txt")).body.ok, true);
});

test("a malformed scope is refused, never widened to the workspace", async () => {
	const bad = await call({ method: "readTextFile", args: ["/workspace/notes.txt"] }, undefined, "{not json");
	assert.equal(bad.status, 400);
	const wrongShape = await call({ method: "readTextFile", args: ["/workspace/notes.txt"] }, { folder: "../x", orchestrator: true });
	assert.equal(wrongShape.status, 400);
});

test("exec in a folder outside the scope is refused", async () => {
	const res = await fetch(`${BASE}/v1/exec`, {
		method: "POST",
		headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}`, "x-confine": JSON.stringify(ALPHA) },
		body: JSON.stringify({ command: "pwd", options: { cwd: "/workspace/beta" } }),
	});
	const text = await res.text();
	assert.match(text, /"ok":false/, text);
});

test("a confined bash that reads a sibling folder gets a hint, not just ENOENT", { skip: bwrapOk ? false : "bwrap not installed here" }, async () => {
	const res = await fetch(`${BASE}/v1/exec`, {
		method: "POST",
		headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}`, "x-confine": JSON.stringify(ALPHA) },
		body: JSON.stringify({ command: "cat ../beta/theirs.txt", options: { cwd: "/workspace/alpha" } }),
	});
	const text = await res.text();
	assert.match(text, /\[sandbox\] This chat can only see its own folder/, text);
});

test("an out-of-folder file path names the chat's folder in its error", async () => {
	const res = await fetch(`${BASE}/v1/exec`, {
		method: "POST",
		headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}`, "x-confine": JSON.stringify(ALPHA) },
		body: JSON.stringify({ command: "pwd", options: { cwd: "/workspace/beta" } }),
	});
	assert.match(await res.text(), /outside this chat's folder alpha/);
});

test("the hint is delivered as a stream chunk without breaking the command result", { skip: bwrapOk ? false : "bwrap not installed here" }, async () => {
	const res = await fetch(`${BASE}/v1/exec`, {
		method: "POST",
		headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}`, "x-confine": JSON.stringify(ALPHA) },
		body: JSON.stringify({ command: "cat ../beta/theirs.txt", options: { cwd: "/workspace/alpha" } }),
	});
	const text = await res.text();
	assert.doesNotMatch(text, /TypeError|"ok":false/, text);
	assert.match(text, /"exitCode":1/, text);
});

// Regression: egressSetup() ran only when the scope has internet on, and crashed the handler with
// "ReferenceError: tmpdir is not defined" (runner/server.ts had no node:os import), closing the
// connection. tsconfig typechecks src/ only, so runner/ was never typechecked and the path was never
// exercised. A confined command with internet on must run cleanly now.
test("a confined command with internet on runs (egress setup does not crash)", { skip: bwrapOk ? false : "bwrap not installed here" }, async () => {
	const res = await fetch(`${BASE}/v1/exec`, {
		method: "POST",
		headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}`, "x-confine": JSON.stringify({ ...ALPHA, internet: true }) },
		body: JSON.stringify({ command: "pwd", options: { cwd: "/workspace/alpha" } }),
	});
	const text = await res.text();
	assert.match(text, /"exitCode":0/, text);
	assert.match(text, /\/workspace\/alpha/, text);
});
