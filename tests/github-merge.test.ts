// github_merge: refuses without a grant (no network call), refuses forks, unpinned or unclean pulls, merges with a merge commit pinned to the checked head, redacts the token.
import { test } from "node:test";
import assert from "node:assert/strict";
import { githubMerge, checkPullForMerge, parsePullNumber, parseExpectedSha, commitTitle, type GithubMergeOptions } from "../src/git/github-merge.ts";

const TOKEN = "ghp_mergetoken1234567890";
const SHA = "abc123abc123abc123abc123abc123abc123abcd";
const OPEN_PULL = {
	number: 29, state: "open", merged: false, draft: false, mergeable: true, mergeable_state: "clean", title: "Allow always",
	base: { ref: "main", repo: { full_name: "acme/widgets" } },
	head: { ref: "agent/b-push-allow-always-v2", sha: SHA, repo: { full_name: "acme/widgets" } },
};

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

const input = (number: unknown = 29, sha: unknown = SHA) => ({ number, sha });

test("no grant: refused, and GitHub is never called", async () => {
	const calls: Call[] = [];
	const r = await githubMerge(opts({ granted: () => false, calls }), "7", input());
	assert.equal(r.isError, true);
	assert.match(r.output, /This folder has no access to github_repo_token/);
	assert.deepEqual(calls, []);
});

test("no token: refused without a call", async () => {
	const calls: Call[] = [];
	const r = await githubMerge(opts({ getToken: () => undefined, calls }), "7", input());
	assert.equal(r.isError, true);
	assert.deepEqual(calls, []);
});

test("an open agent pull request into main is merged with a merge commit pinned to the checked head", async () => {
	const calls: Call[] = [];
	const r = await githubMerge(opts({ calls }), "7", input("29"));
	assert.equal(r.isError, false);
	assert.equal(r.output, "Merged pull request #29 into main with a merge commit (merge999).");
	assert.equal(calls[0]?.url, "https://api.github.com/repos/acme/widgets/pulls/29");
	assert.equal(calls[0]?.method, "GET");
	assert.equal(calls[1]?.url, "https://api.github.com/repos/acme/widgets/pulls/29/merge");
	assert.equal(calls[1]?.method, "PUT");
	const body = JSON.parse(calls[1]!.body!) as { merge_method: string; sha: string };
	assert.equal(body.merge_method, "merge");
	assert.equal(body.sha, SHA);
});

test("a pull request that is not open, merged, a draft, or not from an agent branch is refused before merging", async () => {
	const cases: [Record<string, unknown>, RegExp][] = [
		[{ ...OPEN_PULL, state: "closed" }, /not open/],
		[{ ...OPEN_PULL, merged: true }, /already merged/],
		[{ ...OPEN_PULL, draft: true }, /draft/],
		[{ ...OPEN_PULL, head: { ...OPEN_PULL.head, ref: "main" } }, /agent\/<name>-<task>/],
	];
	for (const [pull, re] of cases) {
		const calls: Call[] = [];
		const r = await githubMerge(opts({ pull, calls }), "7", input());
		assert.equal(r.isError, true);
		assert.match(r.output, re);
		assert.equal(calls.some((c) => c.method === "PUT"), false, "no merge call was made");
	}
});

test("base main is allowed: a clean, pinned agent branch merges into main with a merge commit (owner decision 31 revised)", async () => {
	const calls: Call[] = [];
	const pull = { ...OPEN_PULL, base: { ref: "main", repo: { full_name: "acme/widgets" } } };
	const r = await githubMerge(opts({ pull, calls }), "7", input());
	assert.equal(r.isError, false);
	const put = calls.find((c) => c.method === "PUT");
	assert.ok(put, "expected a PUT merge call");
});

test("a PR into main is still refused unless its head sha is pinned and clean", () => {
	const main = { ...OPEN_PULL, base: { ref: "main", repo: { full_name: "acme/widgets" } } };
	assert.match(checkPullForMerge(main as never, undefined) ?? "", /sha/);
	assert.match(checkPullForMerge({ ...main, mergeable_state: "blocked" } as never, SHA) ?? "", /clean|mergeable/);
});

test("a missing base is refused", () => {
	assert.match(checkPullForMerge({ ...OPEN_PULL, base: undefined } as never, SHA) ?? "", /no base branch/);
});

test("a base other than main is refused before merging (BUG-23)", async () => {
	assert.match(checkPullForMerge({ ...OPEN_PULL, base: { ref: "release", repo: { full_name: "acme/widgets" } } } as never, SHA) ?? "", /base must be main/);
	const calls: Call[] = [];
	const pull = { ...OPEN_PULL, base: { ref: "dev", repo: { full_name: "acme/widgets" } } };
	const r = await githubMerge(opts({ pull, calls }), "7", input());
	assert.equal(r.isError, true);
	assert.match(r.output, /base must be main/);
	assert.equal(calls.some((c) => c.method === "PUT"), false, "no merge call was made");
});

test("a fork pull request is refused before merging", async () => {
	const calls: Call[] = [];
	const pull = { ...OPEN_PULL, head: { ...OPEN_PULL.head, repo: { full_name: "mallory/widgets" } } };
	const r = await githubMerge(opts({ pull, calls }), "7", input());
	assert.equal(r.isError, true);
	assert.match(r.output, /comes from a fork/);
	assert.equal(calls.some((c) => c.method === "PUT"), false);
});

test("a pull request whose head repo is missing (deleted fork) is refused", () => {
	const pull = { ...OPEN_PULL, head: { ...OPEN_PULL.head, repo: null } };
	assert.match(checkPullForMerge(pull as never, SHA) ?? "", /comes from a fork/);
});

test("sha mismatch: the head moved since the check, so nothing is merged", async () => {
	const calls: Call[] = [];
	const pull = { ...OPEN_PULL, head: { ...OPEN_PULL.head, sha: "ffffffffffffffffffffffffffffffffffffffff" } };
	const r = await githubMerge(opts({ pull, calls }), "7", input());
	assert.equal(r.isError, true);
	assert.match(r.output, /head moved to ffff/);
	assert.equal(calls.some((c) => c.method === "PUT"), false);
});

test("sha missing: no sha from the caller is refused before any call", async () => {
	const calls: Call[] = [];
	const r = await githubMerge(opts({ calls }), "7", { number: 29, sha: undefined });
	assert.equal(r.isError, true);
	assert.match(r.output, /sha must be the 40-character/);
	assert.deepEqual(calls, []);
	assert.equal(parseExpectedSha("not-a-sha"), undefined);
});

test("sha missing: GitHub reports no head sha, so the merge is refused, never unpinned", async () => {
	const calls: Call[] = [];
	const pull = { ...OPEN_PULL, head: { ref: OPEN_PULL.head.ref, repo: OPEN_PULL.head.repo } };
	const r = await githubMerge(opts({ pull, calls }), "7", input());
	assert.equal(r.isError, true);
	assert.match(r.output, /did not report the head sha/);
	assert.equal(calls.some((c) => c.method === "PUT"), false);
});

test("not clean: conflicts, unknown or unstable state are refused before merging", async () => {
	const cases: [Record<string, unknown>, RegExp][] = [
		[{ ...OPEN_PULL, mergeable: false, mergeable_state: "dirty" }, /mergeable_state: dirty/],
		[{ ...OPEN_PULL, mergeable: null, mergeable_state: "unknown" }, /mergeable_state: unknown/],
		[{ ...OPEN_PULL, mergeable: true, mergeable_state: "unstable" }, /mergeable_state: unstable/],
	];
	for (const [pull, re] of cases) {
		const calls: Call[] = [];
		const r = await githubMerge(opts({ pull, calls }), "7", input());
		assert.equal(r.isError, true);
		assert.match(r.output, re);
		assert.equal(calls.some((c) => c.method === "PUT"), false);
	}
});

test("title with newlines: the merge commit title is one line", async () => {
	const calls: Call[] = [];
	await githubMerge(opts({ calls, pull: { ...OPEN_PULL, title: "Line one\r\nLine two\nthree\u0000" } }), "7", input());
	const body = JSON.parse(calls[1]!.body!) as { commit_title: string };
	assert.equal(body.commit_title, "Merge pull request #29: Line one Line two three");
	assert.equal(/[\r\n]/.test(body.commit_title), false);
	assert.equal(commitTitle(3, "x".repeat(400)).length, 256);
});

test("a bad pull request number is refused before any call", async () => {
	const calls: Call[] = [];
	const r = await githubMerge(opts({ calls }), "7", input("abc"));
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
	}), "7", input());
	assert.equal(r.isError, true);
	assert.match(r.output, /GitHub returned 405/);
	assert.equal(r.output.includes(TOKEN), false);
});

test("a network error is returned with the token redacted, and nothing is merged", async () => {
	const calls: Call[] = [];
	const r = await githubMerge(opts({
		calls,
		fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
			calls.push({ url: String(url), method: init?.method });
			throw new Error(`socket reset while sending Authorization: Bearer ${TOKEN}`);
		}) as typeof fetch,
	}), "7", input());
	assert.equal(r.isError, true);
	assert.match(r.output, /Could not reach GitHub/);
	assert.equal(r.output.includes(TOKEN), false);
	assert.equal(calls.some((c) => c.method === "PUT"), false);
});

test("a network error on the merge PUT is redacted too", async () => {
	const r = await githubMerge(opts({
		fetchImpl: (async (url: string | URL | Request) => {
			if (String(url).endsWith("/merge")) throw `non-Error ${TOKEN}`;
			return new Response(JSON.stringify(OPEN_PULL), { status: 200 });
		}) as typeof fetch,
	}), "7", input());
	assert.equal(r.isError, true);
	assert.equal(r.output.includes(TOKEN), false);
	assert.match(r.output, /\[redacted\]/);
});

test("a merge reply that does not confirm the merge is an error", async () => {
	const r = await githubMerge(opts({ mergeReply: JSON.stringify({ merged: false, message: "not mergeable" }) }), "7", input());
	assert.equal(r.isError, true);
	assert.match(r.output, /did not confirm the merge/);
});

test("checkPullForMerge and parsePullNumber", () => {
	assert.equal(checkPullForMerge(OPEN_PULL as never, SHA), undefined);
	assert.equal(checkPullForMerge(OPEN_PULL as never, SHA.toUpperCase()), undefined);
	assert.equal(parsePullNumber("29"), 29);
	assert.equal(parsePullNumber(0), undefined);
	assert.equal(parsePullNumber("1.5"), undefined);
	assert.equal(parsePullNumber(-3), undefined);
});
