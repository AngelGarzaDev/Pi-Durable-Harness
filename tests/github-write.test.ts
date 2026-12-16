// github_open: refuses without a grant (no network call), checks input, redacts the token, returns the URL.
import { test } from "node:test";
import assert from "node:assert/strict";
import { githubOpen, checkOpenInput, type GithubOpenOptions } from "../src/git/github-open.ts";

const TOKEN = "ghp_writetoken1234567890";

function opts(over: Partial<GithubOpenOptions> & { calls?: { url: string; method?: string; body?: string }[]; reply?: string; status?: number } = {}): GithubOpenOptions {
	const calls = over.calls ?? [];
	return {
		getToken: () => TOKEN,
		getRemoteUrl: () => "https://github.com/acme/widgets.git",
		granted: () => true,
		fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
			calls.push({ url: String(url), method: init?.method, body: String(init?.body ?? "") });
			return new Response(over.reply ?? JSON.stringify({ number: 7, html_url: "https://github.com/acme/widgets/issues/7" }), { status: over.status ?? 201 });
		}) as typeof fetch,
		...over,
	};
}

test("no grant: refused, and GitHub is never called", async () => {
	const calls: { url: string }[] = [];
	const r = await githubOpen(opts({ granted: () => false, calls }), "7", { kind: "issue", title: "bug" });
	assert.equal(r.isError, true);
	assert.match(r.output, /This folder has no access to github_repo_token/);
	assert.deepEqual(calls, []);
});

test("an issue is posted to the repo's issues API and the URL is returned", async () => {
	const calls: { url: string; method?: string; body?: string }[] = [];
	const r = await githubOpen(opts({ calls }), "7", { kind: "issue", title: "Chat list flickers", body: "steps" });
	assert.equal(r.isError, false);
	assert.equal(r.output, "Opened issue #7: https://github.com/acme/widgets/issues/7");
	assert.equal(calls[0]?.url, "https://api.github.com/repos/acme/widgets/issues");
	assert.equal(calls[0]?.method, "POST");
	assert.deepEqual(JSON.parse(calls[0]!.body!), { title: "Chat list flickers", body: "steps" });
});

test("a pull request needs an agent branch head and goes to main", async () => {
	const calls: { url: string; body?: string }[] = [];
	const r = await githubOpen(opts({ calls, reply: JSON.stringify({ number: 9, html_url: "https://github.com/acme/widgets/pull/9" }) }), "7", { kind: "pull", title: "Resize", head: "agent/b-resize-chats" });
	assert.equal(r.output, "Opened pull request #9: https://github.com/acme/widgets/pull/9");
	assert.equal(calls[0]?.url, "https://api.github.com/repos/acme/widgets/pulls");
	assert.deepEqual(JSON.parse(calls[0]!.body!), { title: "Resize", body: "", head: "agent/b-resize-chats", base: "main" });
});

test("bad input is refused before any call", async () => {
	const bad: [Parameters<typeof checkOpenInput>[0], RegExp][] = [
		[{ kind: "discussion" as "issue", title: "x" }, /kind must be/],
		[{ kind: "issue", title: "   " }, /title is empty/],
		[{ kind: "issue", title: "x".repeat(257) }, /longer than 256/],
		[{ kind: "pull", title: "x" }, /head must be an agent/],
		[{ kind: "pull", title: "x", head: "main" }, /head must be an agent/],
		[{ kind: "pull", title: "x", head: "agent/a-x", base: "dev" }, /base must be main/],
	];
	for (const [input, re] of bad) assert.match(checkOpenInput(input) ?? "", re);
	const calls: unknown[] = [];
	const r = await githubOpen(opts({ calls: calls as never }), "7", { kind: "pull", title: "x", head: "main" });
	assert.equal(r.isError, true);
	assert.deepEqual(calls, []);
});

test("the token never reaches the output, even if GitHub echoes it", async () => {
	const r = await githubOpen(opts({ status: 422, reply: `{"message":"bad ${TOKEN}"}` }), "7", { kind: "issue", title: "x" });
	assert.equal(r.isError, true);
	assert.ok(!r.output.includes(TOKEN));
});

test("refuses a remote that is not a github.com repo", async () => {
	const calls: unknown[] = [];
	const r = await githubOpen(opts({ getRemoteUrl: () => "https://gitlab.com/a/b.git", calls: calls as never }), "7", { kind: "issue", title: "x" });
	assert.equal(r.isError, true);
	assert.deepEqual(calls, []);
});
