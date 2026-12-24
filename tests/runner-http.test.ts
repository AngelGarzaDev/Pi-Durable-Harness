// Starts the real runner in a child process and checks the auth, path and size rules over HTTP.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync, execFileSync, type ChildProcess } from "node:child_process";
import { Agent, request } from "node:http";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { freePort } from "./helpers/free-port.ts";

const TOKEN = "t".repeat(48);
const PORT = await freePort();
const BASE = `http://127.0.0.1:${PORT}`;
// Git bundles now run inside bwrap (Phase 2, one execution path), so the bundle tests need a working
// sandbox probe, not just the binary: some environments (this chat container, no /proc) cannot create
// namespaces. Skip, don't fail, there — the htpc node:24 run exercises them for real.
const BWRAP_OK = (() => {
	if (spawnSync("bwrap", ["--version"]).status !== 0) return false;
	try {
		execFileSync("bwrap", ["--unshare-user-try", "--ro-bind", "/", "/", "--", "true"], { stdio: "ignore", timeout: 5000 });
		return true;
	} catch {
		return false;
	}
})();
const SKIP_SANDBOX = !BWRAP_OK && "bwrap sandbox cannot run in this environment";
let child: ChildProcess;
let workspace = "";
let outside = "";

before(async () => {
	const base = realpathSync(mkdtempSync(join(tmpdir(), "pdw-runner-http-")));
	workspace = join(base, "workspace");
	outside = join(base, "outside");
	mkdirSync(workspace);
	mkdirSync(outside);
	writeFileSync(join(outside, "secret.txt"), "outside-secret");
	symlinkSync(join(outside, "secret.txt"), join(workspace, "link.txt"));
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

const call = (body: unknown, auth: string | null = `Bearer ${TOKEN}`) =>
	fetch(`${BASE}/v1/call`, { method: "POST", headers: { "content-type": "application/json", ...(auth ? { authorization: auth } : {}) }, body: JSON.stringify(body) });

test("healthz needs no token; everything else does", async () => {
	assert.equal((await fetch(`${BASE}/healthz`)).status, 200);
	assert.equal((await call({ method: "exists", args: ["a.txt"] }, null)).status, 401);
	assert.equal((await call({ method: "exists", args: ["a.txt"] }, "Bearer wrong")).status, 401);
	assert.equal((await call({ method: "exists", args: ["a.txt"] }, TOKEN)).status, 401, "scheme required");
});

test("a JSON request with a body over 16 MiB is refused (upload has no limit)", async () => {
	const big = "x".repeat(17 * 1024 * 1024);
	const res = await fetch(`${BASE}/v1/call`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}` }, body: big }).catch((e) => e);
	if (res instanceof Error) return; // connection reset by the server is also a refusal
	assert.equal(res.status, 413);
});

test("paths outside the workspace are refused, including a symlink to outside", async () => {
	const res = await call({ method: "readTextFile", args: [join(outside, "secret.txt")] });
	const text = await res.text();
	assert.doesNotMatch(text, /outside-secret/);
	const link = await call({ method: "readTextFile", args: ["link.txt"] });
	assert.doesNotMatch(await link.text(), /outside-secret/);
});

test("writeFile refuses a symlinked directory component and writes normal files (Phase 0, BUG-09)", async () => {
	// Normal writes still work and create parent directories.
	const okWrite = await (await call({ method: "writeFile", args: ["/workspace/writecheck/deep/file.txt", "hello"] })).json() as { ok: boolean };
	assert.equal(okWrite.ok, true);
	assert.equal(readFileSync(join(workspace, "writecheck", "deep", "file.txt"), "utf8"), "hello");
	// A directory swapped for a symlink to outside: the write is refused and nothing lands outside.
	symlinkSync(outside, join(workspace, "dirlink"));
	const refused = await (await call({ method: "writeFile", args: ["/workspace/dirlink/evil.txt", "pwned"] })).json() as { ok: boolean };
	assert.equal(refused.ok, false);
	assert.equal(existsSync(join(outside, "evil.txt")), false, "nothing was written through the symlink");
	// A symlink to a directory inside the workspace is refused too: writes never follow symlinked
	// components (the same strictness uploads and staged commits have), so the check cannot be raced.
	mkdirSync(join(workspace, "real"), { recursive: true });
	symlinkSync(join(workspace, "real"), join(workspace, "alias"));
	const aliasWrite = await (await call({ method: "writeFile", args: ["/workspace/alias/inside.txt", "x"] })).json() as { ok: boolean };
	assert.equal(aliasWrite.ok, false);
	assert.equal(existsSync(join(workspace, "real", "inside.txt")), false);
});

test("a non-string path is refused instead of crashing", async () => {
	const res = await call({ method: "readTextFile", args: [42] });
	assert.equal(res.status, 200);
	const body = await res.json() as { ok: boolean };
	assert.equal(body.ok, false);
});

test("unknown methods are refused, including prototype names", async () => {
	const body = await (await call({ method: "constructor", args: [] })).json() as { ok: boolean };
	assert.equal(body.ok, false);
});

// /v1/upload streams the body to disk and picks the name itself; it never overwrites. Files over 1 GiB are refused (D6).
const up = (path: string, tries: number, body: Buffer | string) =>
	fetch(`${BASE}/v1/upload`, { method: "POST", headers: { authorization: `Bearer ${TOKEN}`, "x-upload-path": path, "x-upload-tries": String(tries) }, body });

test("upload streams a 20 MB file and writes the exact bytes", async () => {
	const big = Buffer.alloc(20 * 1024 * 1024, 7);
	const res = await up("/workspace/up/big.bin", 1, big);
	assert.equal(res.status, 200);
	assert.deepEqual(await res.json(), { ok: true, name: "big.bin", path: "/workspace/up/big.bin" });
	assert.equal(readFileSync(join(workspace, "up", "big.bin")).length, big.length);
});

test("upload declared over 1 GiB is refused with 413 before the body is read", async () => {
	const { request } = await import("node:http");
	const status = await new Promise<number | undefined>((resolve, reject) => {
		const req = request(`${BASE}/v1/upload`, { method: "POST", headers: { authorization: `Bearer ${TOKEN}`, "x-upload-path": "/workspace/up/huge.bin", "x-upload-tries": "1", "content-length": String(1024 * 1024 * 1024 + 1) } }, (res) => {
			res.resume();
			res.on("end", () => resolve(res.statusCode));
		});
		req.on("error", reject);
		req.end();
	});
	assert.equal(status, 413);
	assert.equal(existsSync(join(workspace, "up", "huge.bin")), false);
});

test("upload aborted mid-stream leaves no final file and no temp (bug 3)", { skip: SKIP_SANDBOX }, async () => {
	// Detection: write one chunk, wait until the worker's .upload-* temp exists in the destination dir
	// (so the upload really began), then destroy the socket mid-body. The server must abort and delete
	// the temp; the partial file must never be linked into place. Covers both a declared content-length
	// that never arrives and a chunked body with no content-length to check.
	async function abortedUpload(folder: string, headers: Record<string, string>) {
		const dir = join(workspace, folder);
		mkdirSync(dir, { recursive: true });
		const temps = () => readdirSync(dir).filter((f) => f.startsWith(".upload-"));
		// Warm this folder's file worker with a completed upload first: a cold bwrap worker spawn for a
		// brand-new bind can take >10s under full-suite load on the htpc gate, which would time out the
		// temp poll below before the upload even begins.
		const warm = await up(`/workspace/${folder}/warm.bin`, 1, "x");
		assert.equal(warm.status, 200, "warm-up upload completes");
		// Fresh non-keep-alive agent: the preceding 1 GiB-declared test leaves a half-dead pooled socket in
		// the global agent, and a request reusing it hangs before its chunk ever reaches the server.
		const req = request(`${BASE}/v1/upload`, { agent: new Agent({ keepAlive: false }), method: "POST", headers: { authorization: `Bearer ${TOKEN}`, "x-upload-path": `/workspace/${folder}/partial.bin`, "x-upload-tries": "1", ...headers } }, (res) => res.resume());
		req.on("error", () => {}); // destroying our own socket below surfaces here
		req.flushHeaders();
		req.write(Buffer.alloc(8192, 9));
		const deadline = Date.now() + 30_000;
		while (Date.now() < deadline && temps().length === 0) await new Promise((r) => setTimeout(r, 25));
		assert.ok(temps().length > 0, "upload temp created before the drop");
		req.destroy();
		const goneBy = Date.now() + 30_000;
		while (Date.now() < goneBy && temps().length > 0) await new Promise((r) => setTimeout(r, 25));
		assert.deepEqual(temps(), [], "temp removed after abort");
		assert.equal(existsSync(join(dir, "partial.bin")), false, "partial file never linked into place");
	}
	await abortedUpload("aborted-cl", { "content-length": "1000000" });
	await abortedUpload("aborted-chunked", {});
});

test("upload takes the next free name when allowed to try more, and never overwrites", async () => {
	writeFileSync(join(workspace, "up-clash.txt"), "original");
	const second = await up("/workspace/up-clash.txt", 3, "new");
	assert.deepEqual(await second.json(), { ok: true, name: "up-clash-2.txt", path: "/workspace/up-clash-2.txt" });
	assert.equal(readFileSync(join(workspace, "up-clash.txt"), "utf8"), "original");
	const refused = await up("/workspace/up-clash.txt", 1, "again");
	assert.equal(refused.status, 409);
	assert.equal(readFileSync(join(workspace, "up-clash.txt"), "utf8"), "original");
	{ const left = readdirSync(workspace).filter((f) => f.startsWith(".upload-")); assert.deepEqual(left, [], "no temp files left behind"); }
});

test("upload refuses paths outside the workspace and bad try counts", async () => {
	assert.equal((await up("/etc/passwd", 1, "x")).status, 400);
	assert.equal((await up("/workspace/a.txt", 0, "x")).status, 400);
	assert.equal((await up("/workspace/a.txt", 51, "x")).status, 400);
});

test("git bundle: main is bundled from the workspace; other branches, no repo and no token are refused", { skip: SKIP_SANDBOX }, async () => {
	const auth = { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" };
	const ask = (body: unknown) => fetch(`${BASE}/v1/git/bundle`, { method: "POST", headers: auth, body: JSON.stringify(body) });
	// Before a repo exists there is no main to bundle.
	const none = await ask({ branch: "main", folder: "bundlerepo" });
	assert.equal(none.status, 422);
	assert.match(((await none.json()) as { error: string }).error, /no repository or no main branch/);
	// A real repo with one commit on main, in the chat folder's own .git (Phase 3: folder required, no root repo).
	const repo = join(workspace, "bundlerepo");
	const { mkdirSync: mk } = await import("node:fs");
	mk(repo, { recursive: true });
	const { execFileSync } = await import("node:child_process");
	const g = (args: string[]) => execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@e", "-c", "init.defaultBranch=main", ...args], { cwd: repo, stdio: "ignore" });
	g(["init", "-q", "-b", "main"]);
	writeFileSync(join(repo, "f.txt"), "bundled");
	g(["add", "f.txt"]);
	g(["commit", "-q", "-m", "bundle me"]);
	const ok = await ask({ branch: "main", folder: "bundlerepo" });
	assert.equal(ok.status, 200);
	assert.equal(ok.headers.get("content-type"), "application/octet-stream");
	const bytes = Buffer.from(await ok.arrayBuffer());
	assert.equal(bytes.subarray(0, 15).toString(), "# v2 git bundle");
	const refused = await ask({ branch: "dev", folder: "bundlerepo" });
	assert.equal(refused.status, 400);
	assert.equal((await fetch(`${BASE}/v1/git/bundle`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).status, 401);
});

test("git bundle: an agent/<name>-<task> branch is bundled alone; other names are refused before git runs", { skip: SKIP_SANDBOX }, async () => {
	const auth = { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" };
	const ask = (body: unknown) => fetch(`${BASE}/v1/git/bundle`, { method: "POST", headers: auth, body: JSON.stringify(body) });
	const { execFileSync } = await import("node:child_process");
	const { mkdirSync: mk2 } = await import("node:fs");
	const agentRepo = join(workspace, "agentrepo");
	mk2(agentRepo, { recursive: true });
	const g = (args: string[]) => execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@e", "-c", "init.defaultBranch=main", ...args], { cwd: agentRepo, stdio: "ignore" });
	g(["init", "-q", "-b", "main"]);
	writeFileSync(join(agentRepo, "agent.txt"), "on agent branch");
	g(["checkout", "-q", "-B", "agent/a-runner-test"]);
	g(["add", "agent.txt"]);
	g(["commit", "-q", "-m", "agent work"]);
	const ok = await ask({ branch: "agent/a-runner-test", folder: "agentrepo" });
	assert.equal(ok.status, 200);
	// Write the bundle to a file: git reads the header and exits, so piping it on stdin can fail with EPIPE.
	const bundleDir = mkdtempSync(join(tmpdir(), "bundle-"));
	const bundlePath = join(bundleDir, "agent.bundle");
	writeFileSync(bundlePath, Buffer.from(await ok.arrayBuffer()));
	const heads = execFileSync("git", ["bundle", "list-heads", bundlePath], { encoding: "utf8" }).trim();
	rmSync(bundleDir, { recursive: true, force: true });
	assert.deepEqual(heads.split("\n").map((l) => l.split(" ")[1]), ["refs/heads/agent/a-runner-test"]);
	for (const bad of ["agent/", "agent/a", "../x", "refs/heads/main"]) assert.equal((await ask({ branch: bad, folder: "agentrepo" })).status, 400, bad);
});

test("git bundle: a chat folder's own repo is bundled; a folder without .git, a bad name and no-parent fallback are refused", { skip: SKIP_SANDBOX }, async () => {
	const auth = { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" };
	const ask = (body: unknown) => fetch(`${BASE}/v1/git/bundle`, { method: "POST", headers: auth, body: JSON.stringify(body) });
	const { execFileSync } = await import("node:child_process");
	const { mkdirSync: mk } = await import("node:fs");
	// The workspace holds several unrelated projects: the repo is the chat folder's own .git.
	const proj = join(workspace, "proj");
	mk(proj, { recursive: true });
	const g = (cwd: string, args: string[]) => execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@e", "-c", "init.defaultBranch=main", ...args], { cwd, stdio: "ignore" });
	g(proj, ["init", "-q", "-b", "main"]);
	writeFileSync(join(proj, "p.txt"), "project");
	g(proj, ["add", "p.txt"]);
	g(proj, ["commit", "-q", "-m", "project commit"]);
	const ok = await ask({ branch: "main", folder: "proj" });
	assert.equal(ok.status, 200);
	assert.equal(Buffer.from(await ok.arrayBuffer()).subarray(0, 15).toString(), "# v2 git bundle");
	// A folder with no .git of its own is refused, even though the workspace root may be a repo (no parent fallback).
	mk(join(workspace, "plain"));
	assert.equal((await ask({ branch: "main", folder: "plain" })).status, 422);
	// Anything that is not a plain folder name is refused.
	assert.equal((await ask({ branch: "main", folder: "../etc" })).status, 400);
	assert.equal((await ask({ branch: "main", folder: "a/b" })).status, 400);
	assert.equal((await ask({ branch: "main", folder: 7 })).status, 400);
});

test("git bundle: directory bundles a nested repo over the root tip; bad directories are refused", { skip: SKIP_SANDBOX }, async () => {
	const auth = { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" };
	const ask = (body: unknown) => fetch(`${BASE}/v1/git/bundle`, { method: "POST", headers: auth, body: JSON.stringify(body) });
	const { execFileSync } = await import("node:child_process");
	const { mkdirSync: mk } = await import("node:fs");
	const repo = join(workspace, "dirrepo");
	mk(repo, { recursive: true });
	const g = (cwd: string, args: string[]) => execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@e", "-c", "init.defaultBranch=main", ...args], { cwd, encoding: "utf8" }).trim();
	g(repo, ["init", "-q", "-b", "main"]);
	writeFileSync(join(repo, "root.txt"), "root");
	g(repo, ["add", "root.txt"]);
	g(repo, ["commit", "-q", "-m", "root commit"]);
	const rootTip = g(repo, ["rev-parse", "HEAD"]);
	const nested = join(repo, "subrepo");
	mk(nested, { recursive: true });
	g(nested, ["init", "-q", "-b", "main"]);
	writeFileSync(join(nested, "nested.txt"), "nested");
	g(nested, ["add", "nested.txt"]);
	g(nested, ["commit", "-q", "-m", "nested commit"]);
	const nestedTip = g(nested, ["rev-parse", "HEAD"]);
	const headsOf = async (body: unknown) => {
		const r = await ask(body);
		assert.equal(r.status, 200, JSON.stringify(body));
		const dir = mkdtempSync(join(tmpdir(), "bundle-"));
		const file = join(dir, "b.bundle");
		writeFileSync(file, Buffer.from(await r.arrayBuffer()));
		const heads = execFileSync("git", ["bundle", "list-heads", file], { encoding: "utf8" }).trim();
		rmSync(dir, { recursive: true, force: true });
		return heads;
	};
	assert.equal(await headsOf({ branch: "main", folder: "dirrepo" }), `${rootTip} refs/heads/main`, "omitted directory = root repo");
	assert.equal(await headsOf({ branch: "main", folder: "dirrepo", directory: "." }), `${rootTip} refs/heads/main`, "'.' = root repo");
	assert.equal(await headsOf({ branch: "main", folder: "dirrepo", directory: "subrepo" }), `${nestedTip} refs/heads/main`, "the nested tip wins over the root tip");
	assert.equal(await headsOf({ branch: "main", folder: "dirrepo", directory: "./subrepo/" }), `${nestedTip} refs/heads/main`, "leading ./ and trailing / normalize");
	for (const bad of ["../x", "/abs", "subrepo/../subrepo", 123]) {
		assert.equal((await ask({ branch: "main", folder: "dirrepo", directory: bad })).status, 400, JSON.stringify(bad));
	}
	mk(join(repo, "plaindir"), { recursive: true });
	assert.equal((await ask({ branch: "main", folder: "dirrepo", directory: "plaindir" })).status, 422, "a subdir without .git is refused, no parent fallback");
});

test("listDir lists a scoped folder over HTTP, hides dotfiles and refuses sibling folders (FOLDER-FILES)", async () => {
	mkdirSync(join(workspace, "ffolder", "sub"), { recursive: true });
	writeFileSync(join(workspace, "ffolder", "a.txt"), "a");
	writeFileSync(join(workspace, "ffolder", ".hidden"), "h");
	mkdirSync(join(workspace, "fother"), { recursive: true });
	writeFileSync(join(workspace, "fother", "secret.txt"), "sibling-secret");
	const scoped = async (path: string) => {
		const res = await fetch(BASE + "/v1/call", { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer " + TOKEN, "x-confine": JSON.stringify({ folder: "ffolder", orchestrator: false }) }, body: JSON.stringify({ method: "listDir", args: [path] }) });
		return (await res.json()) as { ok: boolean; value?: { name: string; kind: string }[]; error?: { code: string } };
	};
	const mine = await scoped("/workspace/ffolder");
	assert.equal(mine.ok, true, JSON.stringify(mine));
	assert.deepEqual(mine.value?.map((e) => e.name), ["sub", "a.txt"]);
	const sibling = await scoped("/workspace/fother");
	assert.equal(sibling.ok, false, JSON.stringify(sibling));
	assert.equal(sibling.error?.code, "permission_denied");
	const whole = await (await call({ method: "listDir", args: ["/workspace/ffolder"] })).json() as { ok: boolean; value?: unknown[] };
	assert.equal(whole.ok, true, JSON.stringify(whole));
});
