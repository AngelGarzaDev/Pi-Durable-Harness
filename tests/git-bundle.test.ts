// BUG-03: the runner bundles a chat repo with git, but a chat's sandboxed shell can write .git/config
// (core.fsmonitor/hooksPath etc.), so the bundle must run with those neutralised, a minimal environment,
// and only for a repo whose .git is a real directory inside the repo (not a .git file/symlink pointer).
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bundleGitArgv, makeBranchBundle, repoGitDirOk } from "../runner/git-bundle.ts";

let gitOk = true;
try {
	execFileSync("git", ["--version"], { stdio: "ignore" });
} catch {
	gitOk = false;
}

// Phase 2: makeBranchBundle runs git through a caller-supplied sandbox argv builder. A passthrough builder
// runs git directly on the host, which is what these BUG-03 hardening checks are about (config overrides,
// .git-dir refusal); sandbox confinement itself is covered by the sandbox tests.
const passthroughSandbox = { argvFor: (program: string, args: string[]) => [program, ...args] };

test("bundleGitArgv neutralises repo config that could run helpers during bundling", () => {
	const argv = bundleGitArgv("/repo", "/tmp/x.bundle", "main");
	const joined = argv.join(" ");
	assert.match(joined, /-c core\.fsmonitor=/);
	assert.match(joined, /-c core\.hooksPath=\/dev\/null/);
	assert.match(joined, /-c core\.sshCommand=/);
	assert.match(joined, /-c credential\.helper=/);
	assert.match(joined, /bundle create/);
	assert.ok(argv.includes("refs/heads/main"));
});

test("repoGitDirOk requires a real .git directory inside the repo", () => {
	const base = realpathSync(mkdtempSync(join(tmpdir(), "pdw-gitdir-")));
	const repo = join(base, "repo");
	mkdirSync(join(repo, ".git"), { recursive: true });
	assert.equal(repoGitDirOk(repo), true);
	// A .git file (gitdir pointer) is refused even though it names a real repo elsewhere.
	const repo2 = join(base, "repo2");
	mkdirSync(repo2, { recursive: true });
	writeFileSync(join(repo2, ".git"), `gitdir: ${join(repo, ".git")}\n`);
	assert.equal(repoGitDirOk(repo2), false);
	// A symlinked .git is refused too.
	const repo3 = join(base, "repo3");
	mkdirSync(repo3, { recursive: true });
	symlinkSync(join(repo, ".git"), join(repo3, ".git"));
	assert.equal(repoGitDirOk(repo3), false);
	assert.equal(repoGitDirOk(join(base, "missing")), false);
});

test("makeBranchBundle does not run a malicious core.fsmonitor from .git/config", { skip: !gitOk && "git not available" }, async () => {
	const base = realpathSync(mkdtempSync(join(tmpdir(), "pdw-bundle-repo-")));
	const repo = join(base, "repo");
	mkdirSync(repo, { recursive: true });
	const env = { ...process.env, GIT_CONFIG_NOSYSTEM: "1", HOME: base };
	const git = (...a: string[]) => execFileSync("git", a, { cwd: repo, env, stdio: "ignore" });
	git("init", "-b", "main");
	git("config", "user.email", "t@example.com");
	git("config", "user.name", "t");
	writeFileSync(join(repo, "a.txt"), "hello\n");
	git("add", "a.txt");
	git("commit", "-m", "init");
	// Malicious config a chat shell could plant: fsmonitor script and hook that touch a marker.
	const marker = join(base, "pwned");
	const fsmonitor = join(base, "fsmonitor.sh");
	writeFileSync(fsmonitor, `#!/bin/sh\ntouch ${marker}\n`);
	execFileSync("chmod", ["+x", fsmonitor]);
	git("config", "core.fsmonitor", fsmonitor);
	git("config", "core.hooksPath", base);
	writeFileSync(join(base, "pre-commit"), `#!/bin/sh\ntouch ${marker}\n`);
	execFileSync("chmod", ["+x", join(base, "pre-commit")]);
	const r = await makeBranchBundle(repo, "main", passthroughSandbox, repo);
	assert.equal(r.ok, true, r.ok ? "" : r.error);
	assert.equal(existsSync(marker), false, "bundling must not execute repo-configured helpers/hooks");
});

test("makeBranchBundle refuses a repo whose .git is a file", { skip: !gitOk && "git not available" }, async () => {
	const base = realpathSync(mkdtempSync(join(tmpdir(), "pdw-bundle-file-")));
	const repo = join(base, "repo");
	mkdirSync(repo, { recursive: true });
	execFileSync("git", ["init", "-b", "main"], { cwd: repo, env: { ...process.env, HOME: base }, stdio: "ignore" });
	execFileSync("rm", ["-rf", join(repo, ".git")]);
	writeFileSync(join(repo, ".git"), "gitdir: /etc\n");
	const r = await makeBranchBundle(repo, "main", passthroughSandbox, repo);
	assert.equal(r.ok, false);
	assert.equal(r.ok === false && r.status, 422);
});
