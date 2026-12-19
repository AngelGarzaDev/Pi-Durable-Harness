// The push service (src/git/git-push.ts) against a real git repo on disk. The runner is replaced by a fetch stub that
// returns a real `git bundle` of a local repo, so the bundle checks, the fast-forward check and the push are real.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GitPushService, NO_TOKEN } from "../src/git/git-push.ts";

const ident = ["-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "init.defaultBranch=main"];
function git(cwd: string, args: string[]): string {
	return execFileSync("git", [...ident, ...args], { cwd, encoding: "utf8", env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null" } }).trim();
}
function commit(repo: string, file: string, text: string, message: string): string {
	writeFileSync(join(repo, file), text);
	git(repo, ["add", file]);
	git(repo, ["commit", "-q", "-m", message]);
	return git(repo, ["rev-parse", "HEAD"]);
}
// The runner's answer: a real bundle of refs/heads/main (plus any extra refs, for the refusal test).
function bundleFetch(repo: string, extraRefs: string[] = []): typeof fetch {
	return async () => {
		const file = join(mkdtempSync(join(tmpdir(), "pdw-test-bundle-")), "b.bundle");
		git(repo, ["bundle", "create", file, "refs/heads/main", ...extraRefs]);
		const { readFileSync } = await import("node:fs");
		return new Response(readFileSync(file), { status: 200 });
	};
}

// Like bundleFetch, but records each request body so tests can assert what the service sent the runner.
function bundleFetchCapture(repo: string, bodies: Record<string, unknown>[]) {
	return (async (_url: unknown, init?: { body?: unknown }) => {
		bodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
		const file = join(mkdtempSync(join(tmpdir(), "pdw-test-bundle-")), "b.bundle");
		git(repo, ["bundle", "create", file, "refs/heads/main"]);
		return new Response(readFileSync(file), { status: 200 });
	}) as typeof fetch;
}

function setup() {
	const root = mkdtempSync(join(tmpdir(), "pdw-git-"));
	const origin = join(root, "origin.git");
	execFileSync("git", ["init", "-q", "--bare", "-b", "main", origin]);
	const work = join(root, "work");
	execFileSync("git", ["init", "-q", "-b", "main", work]);
	const dataDir = join(root, "data");
	return { root, origin, work, dataDir };
}

function service(dataDir: string, origin: string, fetchImpl: typeof fetch, token: string | null = "test-token") {
	return new GitPushService({ dataDir, runnerUrl: "http://runner.test", runnerToken: "r".repeat(32), remoteUrl: origin, getToken: () => token ?? undefined, fetchImpl });
}

const ID = "11111111-2222-4333-8444-555555555555";

test("first push: origin is empty, the proposal lists every file, the push creates main", async () => {
	const s = setup();
	const tip = commit(s.work, "a.txt", "one", "first");
	const svc = service(s.dataDir, s.origin, bundleFetch(s.work));
	const proposed = await svc.propose(ID, "main");
	assert.equal(proposed.ok, true);
	if (!proposed.ok) return;
	assert.equal(proposed.proposal.tip, tip);
	assert.equal(proposed.proposal.remoteTip, undefined);
	assert.equal(proposed.proposal.commitCount, 1);
	assert.deepEqual(proposed.proposal.files, [{ status: "A", path: "a.txt" }]);
	assert.equal(proposed.proposal.commits[0].subject, "first");
	const pushed = await svc.push(ID);
	assert.equal(pushed.ok, true);
	assert.equal(git(s.origin, ["rev-parse", "main"]), tip);
	// Nothing left in the push folder after a push.
	assert.deepEqual(readdirSync(join(s.dataDir, "pushes")), []);
});

test("GP5 reviewer: a legacy local-origin proposal pins no repoKey, only the legacy secret", async () => {
	const s = setup();
	const tip = commit(s.work, "a.txt", "one", "first");
	const svc = service(s.dataDir, s.origin, bundleFetch(s.work));
	const proposed = await svc.propose(ID, "main");
	assert.equal(proposed.ok, true);
	if (!proposed.ok) return;
	assert.equal(proposed.proposal.repoKey, undefined);
	assert.equal(proposed.proposal.secretName, "github_repo_token");
	const pushed = await svc.push(ID);
	assert.equal(pushed.ok, true);
	assert.equal(git(s.origin, ["rev-parse", "main"]), tip);
});

test("second push: fast-forward moves origin main, and the list shows only the new commit", async () => {
	const s = setup();
	commit(s.work, "a.txt", "one", "first");
	const svc = service(s.dataDir, s.origin, bundleFetch(s.work));
	await svc.propose(ID, "main").then((r) => r.ok && svc.push(ID));
	const tip2 = commit(s.work, "a.txt", "two", "second");
	const id2 = "22222222-2222-4333-8444-555555555555";
	const proposed = await svc.propose(id2, "main");
	assert.equal(proposed.ok, true);
	if (!proposed.ok) return;
	assert.equal(proposed.proposal.commitCount, 1);
	assert.deepEqual(proposed.proposal.files, [{ status: "M", path: "a.txt" }]);
	assert.equal((await svc.push(id2)).ok, true);
	assert.equal(git(s.origin, ["rev-parse", "main"]), tip2);
});

test("non-fast-forward: refused at proposal time, so no approval card is offered", async () => {
	const s = setup();
	commit(s.work, "a.txt", "one", "first");
	const svc = service(s.dataDir, s.origin, bundleFetch(s.work));
	await svc.propose(ID, "main").then((r) => r.ok && svc.push(ID));
	// Someone else pushes to origin main from another clone; our local main diverges.
	const other = join(s.root, "other");
	execFileSync("git", ["clone", "-q", s.origin, other]);
	const theirs = commit(other, "b.txt", "theirs", "their change");
	git(other, ["push", "-q", "origin", "main"]);
	commit(s.work, "c.txt", "ours", "our change");
	const id2 = "33333333-2222-4333-8444-555555555555";
	const proposed = await svc.propose(id2, "main");
	assert.equal(proposed.ok, false);
	assert.match(proposed.ok ? "" : proposed.error, /Not a fast-forward/);
	assert.equal(git(s.origin, ["rev-parse", "main"]), theirs, "origin unchanged");
});

test("origin moves after the proposal: push re-checks, refuses, and origin is unchanged", async () => {
	const s = setup();
	commit(s.work, "a.txt", "one", "first");
	const svc = service(s.dataDir, s.origin, bundleFetch(s.work));
	await svc.propose(ID, "main").then((r) => r.ok && svc.push(ID));
	commit(s.work, "a.txt", "two", "second");
	const id2 = "33333333-2222-4333-8444-555555555555";
	assert.equal((await svc.propose(id2, "main")).ok, true);
	const other = join(s.root, "other");
	execFileSync("git", ["clone", "-q", s.origin, other]);
	const theirs = commit(other, "b.txt", "theirs", "their change");
	git(other, ["push", "-q", "origin", "main"]);
	const pushed = await svc.push(id2);
	assert.equal(pushed.ok, false);
	assert.match(pushed.ok ? "" : pushed.error, /Not a fast-forward/);
	assert.equal(git(s.origin, ["rev-parse", "main"]), theirs, "origin unchanged");
	assert.deepEqual(readdirSync(join(s.dataDir, "pushes")), [], "pending files cleaned up");
});

test("a bundle that carries a tag is refused before anything is pushed", async () => {
	const s = setup();
	commit(s.work, "a.txt", "one", "first");
	git(s.work, ["tag", "v1"]);
	const svc = service(s.dataDir, s.origin, bundleFetch(s.work, ["refs/tags/v1"]));
	const proposed = await svc.propose(ID, "main");
	assert.equal(proposed.ok, false);
	assert.match(proposed.ok ? "" : proposed.error, /must contain only refs\/heads\/main/);
	assert.equal(existsSync(join(s.origin, "refs")), true);
	assert.equal(git(s.origin, ["for-each-ref", "--format=%(refname)"]), "", "origin has no refs");
});

test("no token: nothing is fetched from the runner and the error says where to add the token", async () => {
	const s = setup();
	commit(s.work, "a.txt", "one", "first");
	let called = false;
	const svc = service(s.dataDir, s.origin, async () => ((called = true), new Response("")), null);
	const proposed = await svc.propose(ID, "main");
	assert.deepEqual(proposed, { ok: false, error: NO_TOKEN });
	assert.equal(called, false);
});

test("only main is accepted as a branch", async () => {
	const s = setup();
	commit(s.work, "a.txt", "one", "first");
	const svc = service(s.dataDir, s.origin, bundleFetch(s.work));
	assert.equal((await svc.propose(ID, "dev")).ok, false);
});

test("the remote set in the browser is used; GIT_REMOTE_URL is only the fallback", async () => {
	const s = setup();
	commit(s.work, "a.txt", "one", "first");
	const browserRemote = { value: "" };
	const svc = new GitPushService({ dataDir: s.dataDir, runnerUrl: "http://runner.test", runnerToken: "r".repeat(32), remoteUrl: "", getRemoteUrl: () => browserRemote.value, getToken: () => "test-token", fetchImpl: bundleFetch(s.work) });
	const none = await svc.propose(ID, "main");
	assert.equal(none.ok, false);
	if (!none.ok) assert.match(none.error, /No git remote is set/);
	browserRemote.value = s.origin;
	const set = await svc.propose(ID, "main");
	assert.equal(set.ok, true);
	const pushed = await svc.push(ID);
	assert.equal(pushed.ok, true);
	assert.equal(git(s.origin, ["rev-parse", "refs/heads/main"]).trim().length, 40);
});

test("remote changed between propose and push: refused, and nothing lands on the new remote (BUG-18)", async () => {
	const s = setup();
	commit(s.work, "a.txt", "one", "first");
	const browserRemote = { value: s.origin };
	const svc = new GitPushService({ dataDir: s.dataDir, runnerUrl: "http://runner.test", runnerToken: "r".repeat(32), remoteUrl: "", getRemoteUrl: () => browserRemote.value, getToken: () => "test-token", fetchImpl: bundleFetch(s.work) });
	assert.equal((await svc.propose(ID, "main")).ok, true);
	const otherOrigin = join(s.root, "origin2.git");
	execFileSync("git", ["init", "-q", "--bare", "-b", "main", otherOrigin]);
	browserRemote.value = otherOrigin;
	const pushed = await svc.push(ID);
	assert.equal(pushed.ok, false);
	assert.match(pushed.ok ? "" : pushed.error, /remote changed/);
	assert.equal(git(otherOrigin, ["for-each-ref", "--format=%(refname)"]), "", "new remote has no refs");
	assert.deepEqual(readdirSync(join(s.dataDir, "pushes")), [], "proposal consumed");
});

test("the bundle ref is deleted after proposing, so the mirror does not grow (BUG-18)", async () => {
	const s = setup();
	commit(s.work, "a.txt", "one", "first");
	const svc = service(s.dataDir, s.origin, bundleFetch(s.work));
	assert.equal((await svc.propose(ID, "main")).ok, true);
	const mirror = join(s.dataDir, "git-mirror.git");
	assert.equal(execFileSync("git", ["--git-dir", mirror, "for-each-ref", "--format=%(refname)", "refs/bundles"], { encoding: "utf8" }).trim(), "");
	// The objects are still in the mirror: the approved push still works.
	assert.equal((await svc.push(ID)).ok, true);
});

test("overlapping proposes are serialised and both succeed (BUG-18)", async () => {
	const s = setup();
	commit(s.work, "a.txt", "one", "first");
	const svc = service(s.dataDir, s.origin, bundleFetch(s.work));
	const id2 = "44444444-4444-4333-8444-555555555555";
	const id3 = "55555555-5555-4333-8444-555555555555";
	const [r1, r2] = await Promise.all([svc.propose(id2, "main"), svc.propose(id3, "main")]);
	assert.equal(r1.ok, true);
	assert.equal(r2.ok, true);
	const mirror = join(s.dataDir, "git-mirror.git");
	assert.equal(execFileSync("git", ["--git-dir", mirror, "for-each-ref", "--format=%(refname)", "refs/bundles"], { encoding: "utf8" }).trim(), "");
	assert.equal((await svc.push(id3)).ok, true);
});

// The remote (SSH) source: the bundle comes from the injected remoteBundle (the portal in production, a real
// bundle of a local repo here); the runner is never asked, and the proposal carries the host:path source.
function remoteBundleOf(work: string) {
	return async (_host: string, _path: string, branch: string): Promise<Buffer> => {
		const file = join(mkdtempSync(join(tmpdir(), "pdw-test-bundle-")), "b.bundle");
		git(work, ["bundle", "create", file, `refs/heads/${branch}`]);
		return readFileSync(file);
	};
}
function remoteService(dataDir: string, origin: string, work: string, remoteBundle?: (host: string, path: string, branch: string) => Promise<Buffer>) {
	return new GitPushService({
		dataDir,
		runnerUrl: "http://runner.test",
		runnerToken: "r".repeat(32),
		remoteUrl: origin,
		getToken: () => "test-token",
		fetchImpl: async () => {
			throw new Error("the runner must not be asked for a remote-source proposal");
		},
		...(remoteBundle ? { remoteBundle } : {}),
	});
}

test("remote source: the bundle is fetched from the host, the proposal names it, the push lands", async () => {
	const s = setup();
	const tip = commit(s.work, "a.txt", "one", "first");
	const asked: string[] = [];
	const svc = remoteService(s.dataDir, s.origin, s.work, async (host, path, branch) => {
		asked.push(`${host}|${path}|${branch}`);
		return remoteBundleOf(s.work)(host, path, branch);
	});
	const proposed = await svc.propose(ID, "main", "", "", { host: "truenas", path: "/home/piagent/checkout" });
	assert.equal(proposed.ok, true);
	if (!proposed.ok) return;
	assert.deepEqual(asked, ["truenas|/home/piagent/checkout|main"]);
	assert.equal(proposed.proposal.source, "truenas:/home/piagent/checkout");
	assert.equal(proposed.proposal.tip, tip);
	assert.equal((await svc.push(ID)).ok, true);
	assert.equal(git(s.origin, ["rev-parse", "main"]), tip);
});

test("remote source: refused when remote hosts are not configured, and the runner is not asked", async () => {
	const s = setup();
	commit(s.work, "a.txt", "one", "first");
	const svc = remoteService(s.dataDir, s.origin, s.work);
	const proposed = await svc.propose(ID, "main", "", "", { host: "truenas", path: "/home/piagent/checkout" });
	assert.equal(proposed.ok, false);
	if (proposed.ok) return;
	assert.match(proposed.error, /remote hosts are not configured/);
});

test("remote source: a half-given or malformed source is refused before anything is bundled", async () => {
	const s = setup();
	commit(s.work, "a.txt", "one", "first");
	let called = false;
	const svc = remoteService(s.dataDir, s.origin, s.work, async () => ((called = true), Buffer.alloc(0)));
	for (const remote of [
		{ host: "truenas", path: "" },
		{ host: "", path: "/srv/work" },
		{ host: "TrueNAS", path: "/srv/work" },
		{ host: "truenas", path: "relative/work" },
	]) {
		const proposed = await svc.propose(ID, "main", "", "", remote);
		assert.equal(proposed.ok, false, JSON.stringify(remote));
	}
	assert.equal(called, false, "no bundle was requested for a bad source");
});

test("remote source: a bundling failure on the host is the proposal error, and nothing is pushed", async () => {
	const s = setup();
	commit(s.work, "a.txt", "one", "first");
	const svc = remoteService(s.dataDir, s.origin, s.work, async () => {
		throw new Error("Bundling on the remote host failed (exit 128): fatal: no branch (host truenas, path /srv/work)");
	});
	const proposed = await svc.propose(ID, "main", "", "", { host: "truenas", path: "/srv/work" });
	assert.equal(proposed.ok, false);
	if (proposed.ok) return;
	assert.match(proposed.error, /Bundling on the remote host failed/);
	assert.equal(git(s.origin, ["for-each-ref", "--format=%(refname)"]), "");
});

// GP-2 directory: a repo in a subfolder of the chat folder is proposed via the runner body directory;
// a root proposal sends no directory key (today's wire shape); invalid directories and a directory
// combined with a remote source are refused before anything is fetched or bundled.
test("directory: nested repo is proposed and pushed, and the runner body carries directory", async () => {
	const s = setup();
	commit(s.work, "root.txt", "root", "root commit");
	const nested = join(s.work, "subrepo");
	mkdirSync(nested, { recursive: true });
	git(nested, ["init", "-q", "-b", "main"]);
	const nestedTip = commit(nested, "nested.md", "nested", "nested commit");
	const bodies: Record<string, unknown>[] = [];
	const svc = service(s.dataDir, s.origin, bundleFetchCapture(nested, bodies));
	const proposed = await svc.propose(ID, "main", "", "subrepo");
	assert.equal(proposed.ok, true);
	if (!proposed.ok) return;
	assert.equal(proposed.proposal.directory, "subrepo");
	assert.equal(proposed.proposal.tip, nestedTip);
	assert.equal(bodies[0].directory, "subrepo");
	assert.equal((await svc.push(ID)).ok, true);
	assert.equal(git(s.origin, ["rev-parse", "main"]), nestedTip);
});

test("directory: a root proposal sends no directory key and records directory \"\"", async () => {
	const s = setup();
	commit(s.work, "a.txt", "one", "first");
	const bodies: Record<string, unknown>[] = [];
	const svc = service(s.dataDir, s.origin, bundleFetchCapture(s.work, bodies));
	const proposed = await svc.propose(ID, "main");
	assert.equal(proposed.ok, true);
	if (!proposed.ok) return;
	assert.equal(proposed.proposal.directory, "");
	assert.equal("directory" in bodies[0], false, "root wire shape unchanged");
});

test("directory: an invalid directory is refused with fetch NOT called", async () => {
	const s = setup();
	commit(s.work, "a.txt", "one", "first");
	const bodies: Record<string, unknown>[] = [];
	const svc = service(s.dataDir, s.origin, bundleFetchCapture(s.work, bodies));
	for (const bad of ["../evil", "/abs", "a\\b", "x/../y"]) {
		const proposed = await svc.propose(ID, "main", "", bad);
		assert.equal(proposed.ok, false, bad);
		if (!proposed.ok) assert.match(proposed.error, /relative path inside the chat folder/, bad);
	}
	assert.equal(bodies.length, 0, "the runner was never asked");
});

test("directory: combined with a remote source is refused with remoteBundle NOT called", async () => {
	const s = setup();
	commit(s.work, "a.txt", "one", "first");
	let called = false;
	const svc = remoteService(s.dataDir, s.origin, s.work, async () => ((called = true), Buffer.alloc(0)));
	const proposed = await svc.propose(ID, "main", "", "subrepo", { host: "truenas", path: "/srv/work" });
	assert.equal(proposed.ok, false);
	if (!proposed.ok) assert.match(proposed.error, /directory cannot be used with a remote/);
	assert.equal(called, false, "no bundle was requested");
});

test("push: a corrupt proposal file fails cleanly (no throw) and is discarded", async () => {
	const s = setup();
	const svc = service(s.dataDir, s.origin, bundleFetch(s.work));
	const id = "123e4567-e89b-42d3-a456-426614174000";
	const pushes = join(s.dataDir, "pushes");
	mkdirSync(pushes, { recursive: true });
	const file = join(pushes, `${id}.json`);
	writeFileSync(file, "{ trunc");
	const outcome = await svc.push(id);
	assert.equal(outcome.ok, false);
	if (!outcome.ok) assert.match(outcome.error, /corrupt; propose the push again/);
	assert.equal(existsSync(file), false, "corrupt proposal discarded, not orphaned");
});

// GP2: repo<->key pairings refuse before the runner is ever asked.
test("GP2: explicit unpaired repo is refused before the runner is called", async () => {
	const s = setup();
	let fetches = 0;
	const svc = new GitPushService({
		dataDir: s.dataDir,
		runnerUrl: "http://runner.test",
		runnerToken: "r".repeat(32),
		remoteUrl: s.origin,
		readSecret: () => "test-token",
		pairings: () => ({}),
		fetchImpl: (async () => {
			fetches++;
			throw new Error("must not be called");
		}) as typeof fetch,
	});
	const r = await svc.propose("22222222-3333-4444-8555-666666666666", "main", "", "", undefined, "acme/nope");
	assert.equal(r.ok, false);
	if (!r.ok) assert.match(r.error, /not paired with a GitHub key/);
	assert.equal(fetches, 0);
});

test("GP2: paired default repo names its own secret when the key is missing", async () => {
	const s = setup();
	let fetches = 0;
	const svc = new GitPushService({
		dataDir: s.dataDir,
		runnerUrl: "http://runner.test",
		runnerToken: "r".repeat(32),
		remoteUrl: "https://github.com/acme/widgets.git",
		readSecret: () => undefined,
		pairings: () => ({ "acme/widgets": "acme_secret_token" }),
		fetchImpl: (async () => {
			fetches++;
			throw new Error("must not be called");
		}) as typeof fetch,
	});
	const r = await svc.propose("22222222-3333-4444-8666-777777777777", "main");
	assert.equal(r.ok, false);
	if (!r.ok) assert.equal(r.error, "No GitHub token is set. Add it in Secrets as acme_secret_token.");
	assert.equal(fetches, 0);
});
