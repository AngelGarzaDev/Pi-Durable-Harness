// Bash sandbox for confined chats (runner/sandbox.ts). The argv tests run everywhere; the real-process tests
// need bubblewrap and skip with a message where it is not installed (see NOTES: the runner image installs it).
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sandboxArgv, sandboxArgvForDir, sandboxHint } from "../runner/sandbox.js";

const ROOT = "/workspace";

test("sandboxArgv binds only the chat's folder at its virtual path /workspace/<folder>", () => {
	const argv = sandboxArgv(ROOT, { folder: "alpha", orchestrator: false }, "/bin/sh", ["-c", "ls"], "bwrap")!;
	assert.ok(argv);
	const bind = argv.indexOf("--bind");
	assert.equal(argv[bind + 1], "/workspace/alpha");
	assert.equal(argv[bind + 2], "/workspace/alpha");
	assert.equal(argv[argv.indexOf("--chdir") + 1], "/workspace/alpha");
	// Only one bind, and its source is the folder, never the parent workspace.
	const binds = argv.flatMap((a, i) => (a === "--bind" || a === "--ro-bind" || a === "--ro-bind-try" ? [argv[i + 1]] : []));
	assert.ok(!binds.includes("/workspace"), "the parent workspace is not a bind source");
	assert.ok(!argv.includes("/workspace"), "no bare /workspace in the argv: the folder is mounted only at its own path");
	assert.ok(binds.includes("/workspace/alpha"), "the folder is a bind source");
	assert.equal(argv[argv.indexOf("--") + 1], "/bin/sh");
});

test("sandboxArgv asks for a user namespace but does not fail without one (host may block userns)", () => {
	const argv = sandboxArgv(ROOT, { folder: "alpha", orchestrator: false }, "/bin/sh", ["-c", "ls"], "bwrap")!;
	assert.ok(argv.includes("--unshare-user-try"), "--unshare-user-try: userns if allowed, CAP_SYS_ADMIN path if blocked");
	assert.ok(!argv.includes("--unshare-user"), "not --unshare-user: that hard-fails where userns is blocked");
});

test("sandboxArgv mounts no fresh /proc and binds /dev from the host (container-safe)", () => {
	const argv = sandboxArgv(ROOT, { folder: "alpha", orchestrator: false }, "/bin/sh", ["-c", "ls"], "bwrap")!;
	assert.ok(!argv.includes("--proc"), "no --proc: the runner container refuses it");
	assert.ok(!argv.includes("--dev"), "no --dev: the runner container refuses devpts");
	const dd = argv.indexOf("--dev-bind");
	assert.equal(argv[dd + 1], "/dev");
	assert.equal(argv[dd + 2], "/dev");
});

test("the startup probe uses the same argv as a real confined command", () => {
	const real = sandboxArgv(ROOT, { folder: "alpha", orchestrator: false }, "/bin/sh", ["-c", "ls"], "bwrap")!;
	const probeLike = sandboxArgvForDir("/workspace/alpha", "/bin/sh", ["-c", "ls"], "bwrap", "/workspace/alpha");
	assert.deepEqual(probeLike, real);
});

test("sandboxArgv binds the whole workspace for an orchestrator, and still refuses an invalid scope", () => {
	// Phase 2: an orchestrator runs in the same sandbox, with the workspace root bound at /workspace.
	const argv = sandboxArgv(ROOT, { folder: "alpha", orchestrator: true }, "/bin/sh", ["-c", "ls"], "bwrap")!;
	assert.ok(argv, "an orchestrator gets sandbox argv");
	const bind = argv.indexOf("--bind");
	assert.equal(argv[bind + 1], "/workspace", "the workspace root is the bind source");
	assert.equal(argv[bind + 2], "/workspace", "bound at the virtual workspace root");
	assert.equal(argv[argv.indexOf("--chdir") + 1], "/workspace");
	assert.ok(argv.includes("--unshare-net"));
	assert.equal(sandboxArgv(ROOT, { folder: "../etc", orchestrator: false } as any, "sh", []), undefined);
	assert.equal(sandboxArgv(ROOT, { folder: "../etc", orchestrator: true } as any, "sh", []), undefined);
});

const bwrapOk = (() => {
	try {
		execFileSync("bwrap", ["--unshare-user-try", "--ro-bind", "/", "/", "--", "true"], { stdio: "ignore", timeout: 5000 });
		return true;
	} catch {
		return false;
	}
})();

test("a sandboxed command cannot read a sibling folder or list the workspace", { skip: bwrapOk ? false : "bwrap not installed here" }, () => {
	const base = realpathSync(mkdtempSync(join(tmpdir(), "pdw-sandbox-")));
	const ws = join(base, "workspace");
	mkdirSync(join(ws, "alpha"), { recursive: true });
	mkdirSync(join(ws, "beta"));
	writeFileSync(join(ws, "alpha", "mine.txt"), "alpha-own");
	writeFileSync(join(ws, "beta", "theirs.txt"), "beta-secret");
	const run = (cmd: string) => {
		const argv = sandboxArgv(ws, { folder: "alpha", orchestrator: false }, "/bin/sh", ["-c", cmd], "bwrap")!;
		try {
			return { code: 0, out: execFileSync(argv[0]!, argv.slice(1), { encoding: "utf8" }) };
		} catch (e: any) {
			return { code: e.status, out: String(e.stdout ?? "") + String(e.stderr ?? "") };
		}
	};
	assert.equal(run("cat mine.txt").out, "alpha-own");
	// The path the model is told (the location line) is the path bash really sees.
	assert.equal(run("pwd").out, "/workspace/alpha\n");
	assert.equal(run("cat /workspace/alpha/mine.txt").out, "alpha-own");
	assert.notEqual(run("cat ../beta/theirs.txt").code, 0);
	assert.notEqual(run("cat /workspace/beta/theirs.txt").code, 0);
	assert.doesNotMatch(run("ls /workspace").out, /beta/);
});

test("sandboxHint explains a sibling or parent failure, and nothing for unrelated output", () => {
	const h = sandboxHint("cat: ../beta/x: No such file or directory\n", "alpha");
	assert.ok(h, "a hint is returned");
	assert.match(h, /can only see its own folder, \/workspace\/alpha/);
	assert.match(h, /"alpha"/);
	assert.match(h, /reports "No such file"/);
	assert.match(sandboxHint("cat: x: Permission denied", "alpha")!, /can only see/);
	assert.match(sandboxHint("/bin/sh: 1: ps: not found", "alpha")!, /Process information/);
	assert.equal(sandboxHint("hello\n", "alpha"), undefined);
});
