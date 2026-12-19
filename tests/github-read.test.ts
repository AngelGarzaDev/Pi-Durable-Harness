// github_read: refuses without a grant (no network call), builds the API URL from the remote, limits paths, redacts the token.
import { test } from "node:test";
import assert from "node:assert/strict";
import { githubRead, checkReadPath, parseGithubRepo, type GithubReadOptions } from "../src/git/github-read.ts";

const TOKEN = "ghp_testtoken1234567890";

function opts(over: Partial<GithubReadOptions> & { calls?: string[] } = {}): GithubReadOptions {
	const calls = over.calls ?? [];
	return {
		getToken: () => TOKEN,
		getRemoteUrl: () => "https://github.com/acme/widgets.git",
		granted: () => true,
		fetchImpl: (async (url: string | URL | Request) => {
			calls.push(String(url));
			return new Response(JSON.stringify([{ number: 1, title: "hi" }]), { status: 200 });
		}) as typeof fetch,
		...over,
	};
}

test("no grant: refused, and GitHub is never called", async () => {
	const calls: string[] = [];
	const r = await githubRead(opts({ granted: () => false, calls }), "7", "issues");
	assert.equal(r.isError, true);
	assert.match(r.output, /This folder has no access to github_repo_token/);
	assert.deepEqual(calls, []);
});

test("granted: calls the repo API with the bearer token and returns the body", async () => {
	const calls: string[] = [];
	let auth = "";
	const o = opts({
		calls,
		fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
			calls.push(String(url));
			auth = String((init?.headers as Record<string, string>).authorization);
			return new Response("[]", { status: 200 });
		}) as typeof fetch,
	});
	const r = await githubRead(o, "7", "issues?state=open");
	assert.equal(r.isError, false);
	assert.equal(calls[0], "https://api.github.com/repos/acme/widgets/issues?state=open");
	assert.equal(auth, `Bearer ${TOKEN}`);
});

test("the token never reaches the output, even if GitHub echoes it", async () => {
	const o = opts({ fetchImpl: (async () => new Response(`echo ${TOKEN}`, { status: 200 })) as typeof fetch });
	const r = await githubRead(o, "7", "branches");
	assert.equal(r.output, "echo [redacted]");
	const err = await githubRead(opts({ fetchImpl: (async () => new Response(`bad ${TOKEN}`, { status: 401 })) as typeof fetch }), "7", "branches");
	assert.equal(err.isError, true);
	assert.ok(!err.output.includes(TOKEN));
});

test("refuses a remote that is not a github.com repo", async () => {
	for (const remote of ["http://github.com/a/b", "https://evil.example/a/b", "https://user:pw@github.com/a/b", "https://github.com/a/b/c", ""]) {
		const calls: string[] = [];
		const r = await githubRead(opts({ getRemoteUrl: () => remote, calls }), "7", "issues");
		assert.equal(r.isError, true, remote);
		assert.deepEqual(calls, [], remote);
	}
	assert.deepEqual(parseGithubRepo("https://github.com/acme/widgets"), { owner: "acme", repo: "widgets" });
});

test("only the listed resources and plain paths are allowed", () => {
	assert.equal(checkReadPath("issues").ok, true);
	assert.equal(checkReadPath("/contents/README.md").ok, true);
	assert.equal(checkReadPath("pulls/12").ok, true);
	for (const bad of ["user", "orgs/x", "repos/x/y/actions/secrets", "issues/../../user", "issues/%2e%2e", "issues;x", "commits\nx"]) {
		assert.equal(checkReadPath(bad).ok, false, bad);
	}
});

test("long bodies are cut at the limit", async () => {
	const o = opts({ fetchImpl: (async () => new Response("x".repeat(25000), { status: 200 })) as typeof fetch });
	const r = await githubRead(o, "7", "commits");
	assert.match(r.output, /\[truncated at 20000 characters\]$/);
});

// GP2: repo<->key pairings. An explicit repo must be paired; its own secret is used (never the legacy token).
const PAIRED_TOKEN = "ghp_pairedtoken9876543210";
function pairedOpts(over: Partial<GithubReadOptions> & { calls?: string[] } = {}): GithubReadOptions {
	return opts({
		pairings: () => ({ "acme/other": "acme_secret_token" }),
		readSecret: (name) => (name === "acme_secret_token" ? PAIRED_TOKEN : TOKEN),
		granted: (_c, name) => name === "acme_secret_token",
		...over,
	});
}

test("explicit paired repo (shorthand and URL) uses its own key and repo", async () => {
	for (const repo of ["acme/other", "https://github.com/Acme/Other.git"]) {
		const calls: string[] = [];
		let auth = "";
		const o = pairedOpts({
			calls,
			fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
				calls.push(String(url));
				auth = String((init?.headers as Record<string, string>).authorization);
				return new Response("[]", { status: 200 });
			}) as typeof fetch,
		});
		const r = await githubRead(o, "7", "issues", repo);
		assert.equal(r.isError, false, repo);
		assert.match(calls[0], /^https:\/\/api\.github\.com\/repos\/[Aa]cme\/[Oo]ther\/issues$/);
		assert.equal(auth, `Bearer ${PAIRED_TOKEN}`);
	}
});

test("explicit unpaired repo is refused before any call", async () => {
	const calls: string[] = [];
	const r = await githubRead(pairedOpts({ calls }), "7", "issues", "acme/nope");
	assert.equal(r.isError, true);
	assert.match(r.output, /not paired with a GitHub key/);
	assert.deepEqual(calls, []);
});

test("paired repo without a grant for its secret is refused by name", async () => {
	const calls: string[] = [];
	const o = pairedOpts({ calls, granted: (_c, name) => name === "github_repo_token" });
	const r = await githubRead(o, "7", "issues", "acme/other");
	assert.equal(r.isError, true);
	assert.match(r.output, /no access to acme_secret_token/);
	assert.deepEqual(calls, []);
});

test("GP5 reviewer: legacy error order \u2014 missing token beats a bad remote with no repo given", async () => {
	const calls: string[] = [];
	const o = opts({
		getToken: () => "",
		getRemoteUrl: () => "not a repo",
		fetchImpl: (async (url: string | URL | Request) => {
			calls.push(String(url));
			return new Response("[]", { status: 200 });
		}) as typeof fetch,
	});
	const r = await githubRead(o, "7", "issues");
	assert.equal(r.isError, true);
	assert.match(r.output, /No GitHub token is set\. Add it in Secrets as github_repo_token\./);
	assert.deepEqual(calls, []);
});
