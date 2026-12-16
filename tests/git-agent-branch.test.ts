// Pushing an agent/<name>-<task> branch (agent/a-push-branch): policy, bundle heads, and the push service.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GitPushService } from "../src/git/git-push.ts";
import { checkBranch, checkBundleHeads } from "../src/git/git-policy.ts";

const ident = ["-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "init.defaultBranch=main"];
const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null" };
function git(cwd: string, args: string[]): string {
	return execFileSync("git", [...ident, ...args], { cwd, encoding: "utf8", env }).trim();
}
function commit(repo: string, text: string, message: string): string {
	writeFileSync(join(repo, "a.txt"), text);
	git(repo, ["add", "a.txt"]);
	git(repo, ["commit", "-q", "-m", message]);
	return git(repo, ["rev-parse", "HEAD"]);
}
// The runner's answer: a real bundle of refs/heads/<branch>, as the runner makes it.
function bundleFetch(repo: string, branch: string): typeof fetch {
	return async () => {
		const file = join(mkdtempSync(join(tmpdir(), "pdw-agent-bundle-")), "b.bundle");
		git(repo, ["bundle", "create", file, `refs/heads/${branch}`]);
		return new Response(readFileSync(file), { status: 200 });
	};
}
function setup() {
	const root = mkdtempSync(join(tmpdir(), "pdw-agent-"));
	const origin = join(root, "origin.git");
	execFileSync("git", ["init", "-q", "--bare", "-b", "main", origin]);
	const work = join(root, "work");
	execFileSync("git", ["init", "-q", "-b", "main", work]);
	return { origin, work, dataDir: join(root, "data") };
}
const ID = "11111111-2222-4333-8444-555555555555";
const TOKEN = "test-token";
function service(s: ReturnType<typeof setup>, branch: string) {
	return new GitPushService({ dataDir: s.dataDir, runnerUrl: "http://runner.test", runnerToken: "r".repeat(32), remoteUrl: s.origin, getToken: () => TOKEN, fetchImpl: bundleFetch(s.work, branch) });
}
const originRefs = (origin: string) => git(origin, ["for-each-ref", "--format=%(refname)"]);

test("policy: main and agent/<name>-<task> are allowed; other names are refused", () => {
	for (const ok of ["main", "agent/a-push-branch", "agent/b-resize-chats", "agent/a-x-y-z"]) assert.equal(checkBranch(ok).ok, true, ok);
	for (const bad of ["agent/", "agent/a", "agent/a-", "agent/-x", "agent/A-x", "../x", "agent/../x", "refs/heads/main", "refs/heads/agent/a-x", "dev", "", undefined, 3, "agent/a-x/y", "agent/a-" + "x".repeat(80)]) {
		assert.equal(checkBranch(bad).ok, false, String(bad));
	}
});

test("bundle heads: an agent branch bundle carries only that branch", () => {
	const sha = "a".repeat(40);
	assert.deepEqual(checkBundleHeads(`${sha} refs/heads/agent/a-x\n`, "agent/a-x"), { ok: true, tip: sha });
	assert.equal(checkBundleHeads(`${sha} refs/heads/main\n`, "agent/a-x").ok, false, "main refused for an agent push");
	assert.equal(checkBundleHeads(`${sha} refs/heads/agent/a-x\n${sha} refs/heads/main\n`, "agent/a-x").ok, false, "extra branch refused");
	assert.equal(checkBundleHeads(`${sha} refs/heads/agent/a-x\n`, "main").ok, false, "agent bundle refused for main");
});

test("an agent branch is proposed and pushed as a new origin branch; origin main is untouched", async () => {
	const s = setup();
	commit(s.work, "one", "first");
	git(s.work, ["checkout", "-q", "-b", "agent/a-push-branch"]);
	const tip = commit(s.work, "two", "second");
	const svc = service(s, "agent/a-push-branch");
	const proposed = await svc.propose(ID, "agent/a-push-branch");
	assert.equal(proposed.ok, true, proposed.ok ? "" : proposed.error);
	if (!proposed.ok) return;
	assert.equal(proposed.proposal.branch, "agent/a-push-branch");
	assert.equal(proposed.proposal.commitCount, 2);
	const pushed = await svc.push(ID);
	assert.equal(pushed.ok, true, pushed.ok ? "" : pushed.error);
	assert.equal(pushed.ok && pushed.message, "Pushed 2 commit(s) to origin agent/a-push-branch.");
	assert.equal(git(s.origin, ["rev-parse", "refs/heads/agent/a-push-branch"]), tip);
	assert.equal(originRefs(s.origin).includes("refs/heads/main"), false, "origin main not created");
});

test("a non-fast-forward agent push is refused and origin's branch is unchanged", async () => {
	const s = setup();
	commit(s.work, "one", "first");
	git(s.work, ["checkout", "-q", "-b", "agent/a-task"]);
	const base = commit(s.work, "two", "second");
	git(s.work, ["push", "-q", s.origin, "agent/a-task:refs/heads/agent/a-task"]);
	// Origin moves on from another checkout: a commit this bundle does not contain.
	const other = mkdtempSync(join(tmpdir(), "pdw-agent-other-"));
	git(other, ["clone", "-q", s.origin, "."]);
	git(other, ["checkout", "-q", "agent/a-task"]);
	const remoteTip = commit(other, "remote change", "remote");
	git(other, ["push", "-q", "origin", "agent/a-task"]);
	// This checkout diverges from the old base.
	git(s.work, ["reset", "-q", "--hard", base]);
	commit(s.work, "local change", "local");
	const svc = service(s, "agent/a-task");
	const proposed = await svc.propose(ID, "agent/a-task");
	let refused = !proposed.ok;
	if (proposed.ok) {
		const pushed = await svc.push(ID);
		refused = !pushed.ok;
	}
	assert.equal(refused, true, "non-fast-forward must be refused");
	assert.equal(git(s.origin, ["rev-parse", "refs/heads/agent/a-task"]), remoteTip, "origin branch unchanged");
});

test("a bad branch name is refused before any bundle is requested", async () => {
	const s = setup();
	commit(s.work, "one", "first");
	let asked = false;
	const svc = new GitPushService({ dataDir: s.dataDir, runnerUrl: "http://runner.test", runnerToken: "r".repeat(32), remoteUrl: s.origin, getToken: () => TOKEN, fetchImpl: async () => ((asked = true), new Response("")) });
	for (const bad of ["../x", "agent/", "refs/heads/main"]) {
		const proposed = await svc.propose(ID, bad);
		assert.equal(proposed.ok, false, bad);
	}
	assert.equal(asked, false);
});

// Regression: a new agent branch on top of an existing origin main was counted from the root (157 shown for 3 new commits).
test("a new agent branch lists only its own commits, counted from the merge-base with origin main", async () => {
	const s = setup();
	commit(s.work, "one", "root");
	const c2 = commit(s.work, "two", "main two");
	commit(s.work, "three", "main three");
	git(s.work, ["remote", "add", "origin", s.origin]);
	git(s.work, ["push", "-q", "origin", "main"]);
	git(s.work, ["checkout", "-q", "-b", "agent/a-count", c2]);
	commit(s.work, "x1", "branch one");
	commit(s.work, "x2", "branch two");
	const tip = commit(s.work, "x3", "branch three");
	const svc = service(s, "agent/a-count");
	const proposed = await svc.propose(ID, "agent/a-count");
	assert.equal(proposed.ok, true, proposed.ok ? "" : proposed.error);
	if (!proposed.ok) return;
	assert.equal(proposed.proposal.commitCount, 3, "only the three branch commits, not the root or main");
	assert.deepEqual(proposed.proposal.commits.map((c) => c.subject), ["branch three", "branch two", "branch one"]);
	assert.deepEqual(proposed.proposal.files.map((f) => f.path), ["a.txt"]);
	const pushed = await svc.push(ID);
	assert.equal(pushed.ok && pushed.message, "Pushed 3 commit(s) to origin agent/a-count.");
	assert.equal(git(s.origin, ["rev-parse", "refs/heads/agent/a-count"]), tip);
});
