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
