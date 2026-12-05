// github_merge: refuses without a grant (no network call), checks the pull request, merges with a merge commit pinned to the checked head, redacts the token.
import { test } from "node:test";
import assert from "node:assert/strict";
import { githubMerge, checkPullForMerge, parsePullNumber, type GithubMergeOptions } from "../src/github-merge.ts";

const TOKEN = "ghp_mergetoken1234567890";
const OPEN_PULL = { number: 29, state: "open", merged: false, draft: false, title: "Allow always", base: { ref: "main" }, head: { ref: "agent/b-push-allow-always-v2", sha: "abc123" } };

type Call = { url: string; method?: string; body?: string };

function opts(over: Partial<GithubMergeOptions> & { calls?: Call[]; pull?: unknown; mergeReply?: string; mergeStatus?: number } = {}): GithubMergeOptions {
	const calls = over.calls ?? [];
	return {
		getToken: () => TOKEN,
		getRemoteUrl: () => "https://github.com/acme/widgets.git",
		granted: () => true,
		fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
			const u = String(url);
			calls.push({ url: u, method: init?.method, body: String(init?.body ?? "") });
			if (u.endsWith("/merge")) {
				return new Response(over.mergeReply ?? JSON.stringify({ merged: true, sha: "merge999" }), { status: over.mergeStatus ?? 200 });
			}
			return new Response(JSON.stringify(over.pull ?? OPEN_PULL), { status: 200 });
		}) as typeof fetch,
		...over,
	};
}

test("no grant: refused, and GitHub is never called", async () => {
	const calls: Call[] = [];
	const r = await githubMerge(opts({ granted: () => false, calls }), "7", { number: 29 });
	assert.equal(r.isError, true);
	assert.match(r.output, /This folder has no access to github_repo_token/);
	assert.deepEqual(calls, []);
});

test("no token: refused without a call", async () => {
	const calls: Call[] = [];
	const r = await githubMerge(opts({ getToken: () => undefined, calls }), "7", { number: 29 });
	assert.equal(r.isError, true);
	assert.deepEqual(calls, []);
});

test("an open agent pull request is merged with a merge commit pinned to the checked head", async () => {
	const calls: Call[] = [];
	const r = await githubMerge(opts({ calls }), "7", { number: "29" });
	assert.equal(r.isError, false);
	assert.equal(r.output, "Merged pull request #29 into main with a merge commit (merge999).");
	assert.equal(calls[0]?.url, "https://api.github.com/repos/acme/widgets/pulls/29");
	assert.equal(calls[0]?.method, "GET");
	assert.equal(calls[1]?.url, "https://api.github.com/repos/acme/widgets/pulls/29/merge");
	assert.equal(calls[1]?.method, "PUT");
	const body = JSON.parse(calls[1]!.body!) as { merge_method: string; sha: string };
	assert.equal(body.merge_method, "merge");
	assert.equal(body.sha, "abc123");
});

test("a pull request that is not open, merged, a draft, or not into main is refused before merging", async () => {
	const cases: [Record<string, unknown>, RegExp][] = [
		[{ ...OPEN_PULL, state: "closed" }, /not open/],
		[{ ...OPEN_PULL, merged: true }, /already merged/],
		[{ ...OPEN_PULL, draft: true }, /draft/],
		[{ ...OPEN_PULL, base: { ref: "dev" } }, /base must be main/],
		[{ ...OPEN_PULL, head: { ref: "main", sha: "x" } }, /agent\/<name>-<task>/],
	];
	for (const [pull, re] of cases) {
		const calls: Call[] = [];
		const r = await githubMerge(opts({ pull, calls }), "7", { number: 29 });
		assert.equal(r.isError, true);
		assert.match(r.output, re);
		assert.equal(calls.some((c) => c.method === "PUT"), false, "no merge call was made");
	}
});

test("a bad pull request number is refused before any call", async () => {
	const calls: Call[] = [];
	const r = await githubMerge(opts({ calls }), "7", { number: "abc" });
	assert.equal(r.isError, true);
	assert.match(r.output, /positive pull request number/);
	assert.deepEqual(calls, []);
});

test("a GitHub refusal is returned with the token redacted", async () => {
	const r = await githubMerge(opts({
		fetchImpl: (async (url: string | URL | Request) => {
			if (String(url).endsWith("/merge")) return new Response(`denied for ${TOKEN}`, { status: 405 });
			return new Response(JSON.stringify(OPEN_PULL), { status: 200 });
		}) as typeof fetch,
	}), "7", { number: 29 });
	assert.equal(r.isError, true);
	assert.match(r.output, /GitHub returned 405/);
	assert.equal(r.output.includes(TOKEN), false);
});

test("a merge reply that does not confirm the merge is an error", async () => {
	const r = await githubMerge(opts({ mergeReply: JSON.stringify({ merged: false, message: "not mergeable" }) }), "7", { number: 29 });
	assert.equal(r.isError, true);
	assert.match(r.output, /did not confirm the merge/);
});

test("checkPullForMerge and parsePullNumber", () => {
	assert.equal(checkPullForMerge(OPEN_PULL as never), undefined);
	assert.equal(parsePullNumber("29"), 29);
	assert.equal(parsePullNumber(0), undefined);
	assert.equal(parsePullNumber("1.5"), undefined);
	assert.equal(parsePullNumber(-3), undefined);
});
