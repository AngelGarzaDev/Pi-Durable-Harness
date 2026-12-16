// github_close: refuses without a grant (no network call), refuses non-open items and wrong-kind calls before closing,
// posts an optional closing comment before the PATCH, requires GitHub to confirm state "closed", redacts the token.
import { test } from "node:test";
import assert from "node:assert/strict";
import { githubClose, checkCloseInput, checkItemForClose, CLOSE_COMMENT_LIMIT, type GithubCloseOptions } from "../src/git/github-close.ts";

const TOKEN = "ghp_closetoken1234567890";

type Call = { url: string; method?: string; body?: string };

const OPEN_PULL = { number: 91, state: "open", merged: false, html_url: "https://github.com/acme/widgets/pull/91" };
const OPEN_ISSUE = { number: 7, state: "open", html_url: "https://github.com/acme/widgets/issues/7" };

function opts(over: Partial<GithubCloseOptions> & { calls?: Call[]; item?: unknown; itemStatus?: number; patchReply?: string; patchStatus?: number; commentStatus?: number } = {}): GithubCloseOptions {
	const calls = over.calls ?? [];
	return {
		getToken: () => TOKEN,
		getRemoteUrl: () => "https://github.com/acme/widgets.git",
		granted: () => true,
		fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
			const u = String(url);
			const method = init?.method ?? "GET";
			calls.push({ url: u, method, body: String(init?.body ?? "") });
			if (method === "POST") return new Response(JSON.stringify({ id: 55 }), { status: over.commentStatus ?? 201 });
			if (method === "PATCH") {
				const isPull = u.includes("/pulls/");
				const item = (over.item ?? (isPull ? OPEN_PULL : OPEN_ISSUE)) as { number: number; html_url: string };
				return new Response(over.patchReply ?? JSON.stringify({ number: item.number, state: "closed", html_url: item.html_url }), { status: over.patchStatus ?? 200 });
			}
			const isPull = u.includes("/pulls/");
			return new Response(JSON.stringify(over.item ?? (isPull ? OPEN_PULL : OPEN_ISSUE)), { status: over.itemStatus ?? 200 });
		}) as typeof fetch,
		...over,
	};
}

test("no grant: refused, and GitHub is never called", async () => {
	const calls: Call[] = [];
	const r = await githubClose(opts({ granted: () => false, calls }), "7", { kind: "pull", number: "91" });
	assert.equal(r.isError, true);
	assert.match(r.output, /This folder has no access to github_repo_token/);
	assert.deepEqual(calls, []);
});

test("no token: refused without a call", async () => {
	const calls: Call[] = [];
	const r = await githubClose(opts({ getToken: () => undefined, calls }), "7", { kind: "issue", number: 7 });
	assert.equal(r.isError, true);
	assert.deepEqual(calls, []);
});

test("an open pull request is closed with a PATCH, no comment call when no comment is given", async () => {
	const calls: Call[] = [];
	const r = await githubClose(opts({ calls }), "7", { kind: "pull", number: "91" });
	assert.equal(r.isError, false);
	assert.equal(r.output, "Closed pull request #91: https://github.com/acme/widgets/pull/91.");
	assert.equal(calls.length, 2);
	assert.equal(calls[0]?.url, "https://api.github.com/repos/acme/widgets/pulls/91");
	assert.equal(calls[0]?.method, "GET");
	assert.equal(calls[1]?.url, "https://api.github.com/repos/acme/widgets/pulls/91");
	assert.equal(calls[1]?.method, "PATCH");
	assert.deepEqual(JSON.parse(calls[1]!.body!), { state: "closed" });
});

test("an open issue with a comment: the comment is posted to the issues endpoint before the close", async () => {
	const calls: Call[] = [];
	const r = await githubClose(opts({ calls }), "7", { kind: "issue", number: 7, comment: "Closing: fixed by #9." });
	assert.equal(r.isError, false);
	assert.equal(r.output, "Closed issue #7: https://github.com/acme/widgets/issues/7. Closing comment posted first.");
	assert.deepEqual(calls.map((c) => c.method), ["GET", "POST", "PATCH"]);
	assert.equal(calls[1]?.url, "https://api.github.com/repos/acme/widgets/issues/7/comments");
	assert.deepEqual(JSON.parse(calls[1]!.body!), { body: "Closing: fixed by #9." });
	assert.equal(calls[2]?.url, "https://api.github.com/repos/acme/widgets/issues/7");
});

test("a pull request comment also goes to the issues-comments endpoint (PRs are issues there)", async () => {
	const calls: Call[] = [];
	const r = await githubClose(opts({ calls }), "7", { kind: "pull", number: 91, comment: "Superseded by #93; closing unmerged." });
	assert.equal(r.isError, false);
	assert.equal(calls[1]?.url, "https://api.github.com/repos/acme/widgets/issues/91/comments");
	assert.match(r.output, /Closing comment posted first\.$/);
});

test("a whitespace-only comment posts nothing and still closes", async () => {
	const calls: Call[] = [];
	const r = await githubClose(opts({ calls }), "7", { kind: "issue", number: 7, comment: "  \n " });
	assert.equal(r.isError, false);
	assert.deepEqual(calls.map((c) => c.method), ["GET", "PATCH"]);
});

test("bad input is refused before any call", async () => {
	const bad: [Parameters<typeof checkCloseInput>[0], RegExp][] = [
		[{ kind: "discussion", number: 7 }, /kind must be/],
		[{ kind: "issue", number: "abc" }, /positive/],
		[{ kind: "issue", number: 0 }, /positive/],
		[{ kind: "issue", number: -3 }, /positive/],
		[{ kind: "issue", number: "1.5" }, /positive/],
		[{ kind: "issue", number: 7, comment: 42 }, /comment must be text/],
		[{ kind: "issue", number: 7, comment: "x".repeat(CLOSE_COMMENT_LIMIT + 1) }, /longer than 20000/],
	];
	for (const [input, re] of bad) assert.match(checkCloseInput(input) ?? "", re);
	const calls: Call[] = [];
	const r = await githubClose(opts({ calls }), "7", { kind: "pull", number: "x" });
	assert.equal(r.isError, true);
	assert.deepEqual(calls, []);
});

test("an already-closed item is refused before any comment or PATCH", async () => {
	for (const [kind, number, item, re] of [
		["issue", 7, { ...OPEN_ISSUE, state: "closed" }, /issue is already closed/],
		["pull", 91, { ...OPEN_PULL, state: "closed" }, /pull request is already closed/],
	] as const) {
		const calls: Call[] = [];
		const r = await githubClose(opts({ calls, item }), "7", { kind, number, comment: "why" });
		assert.equal(r.isError, true, kind);
		assert.match(r.output, re);
		assert.match(r.output, /Nothing was closed\.$/);
		assert.deepEqual(calls.map((c) => c.method), ["GET"], kind);
	}
});

test("an already-merged pull request is refused: there is nothing to close", async () => {
	const calls: Call[] = [];
	const r = await githubClose(opts({ calls, item: { ...OPEN_PULL, state: "closed", merged: true } }), "7", { kind: "pull", number: 91 });
	assert.equal(r.isError, true);
	assert.match(r.output, /already merged/);
	assert.deepEqual(calls.map((c) => c.method), ["GET"]);
});

test("kind issue aimed at a pull request number is refused and points at kind pull", async () => {
	const calls: Call[] = [];
	const item = { ...OPEN_PULL, pull_request: { url: "https://api.github.com/repos/acme/widgets/pulls/91" } };
	const r = await githubClose(opts({ calls, item }), "7", { kind: "issue", number: 91 });
	assert.equal(r.isError, true);
	assert.match(r.output, /is a pull request, not an issue\. Use kind "pull"/);
	assert.deepEqual(calls.map((c) => c.method), ["GET"]);
});

test("checkItemForClose: open passes, closed/merged/wrong-kind fail", () => {
	assert.equal(checkItemForClose("issue", OPEN_ISSUE), undefined);
	assert.equal(checkItemForClose("pull", OPEN_PULL), undefined);
	assert.match(checkItemForClose("issue", { state: "closed" }) ?? "", /already closed/);
	assert.match(checkItemForClose("pull", { state: "closed", merged: true }) ?? "", /already merged/);
	assert.match(checkItemForClose("issue", { state: "open", pull_request: {} }) ?? "", /kind "pull"/);
	// A pull fetch has no pull_request field; its absence must not trip the issue check either way.
	assert.equal(checkItemForClose("pull", { state: "open", pull_request: {} }), undefined);
});

test("a refused closing comment aborts the close (no PATCH)", async () => {
	const calls: Call[] = [];
	const r = await githubClose(opts({ calls, commentStatus: 422 }), "7", { kind: "issue", number: 7, comment: "why" });
	assert.equal(r.isError, true);
	assert.match(r.output, /refused the closing comment \(422/);
	assert.match(r.output, /Nothing was closed\.$/);
	assert.deepEqual(calls.map((c) => c.method), ["GET", "POST"]);
});

test("a PATCH reply that does not confirm state closed is an error", async () => {
	const r = await githubClose(opts({ patchReply: JSON.stringify({ number: 7, state: "open" }) }), "7", { kind: "issue", number: 7 });
	assert.equal(r.isError, true);
	assert.match(r.output, /did not confirm the close/);
});

test("a GitHub error on the pre-check GET is returned and nothing is closed", async () => {
	const calls: Call[] = [];
	const r = await githubClose(opts({ calls, item: { message: "Not Found" }, itemStatus: 404 }), "7", { kind: "pull", number: 999 });
	assert.equal(r.isError, true);
	assert.match(r.output, /GitHub returned 404/);
	assert.deepEqual(calls.map((c) => c.method), ["GET"]);
});

test("refuses a remote that is not a github.com repo", async () => {
	const calls: Call[] = [];
	const r = await githubClose(opts({ getRemoteUrl: () => "https://gitlab.com/a/b.git", calls }), "7", { kind: "issue", number: 7 });
	assert.equal(r.isError, true);
	assert.deepEqual(calls, []);
});

test("the token never reaches the output, even when GitHub echoes it or the network throws it", async () => {
	const r = await githubClose(opts({ itemStatus: 401, item: { message: `bad ${TOKEN}` } }), "7", { kind: "issue", number: 7 });
	assert.equal(r.isError, true);
	assert.equal(r.output.includes(TOKEN), false);

	const net = await githubClose(opts({
		fetchImpl: (async () => {
			throw new Error(`socket reset while sending Authorization: Bearer ${TOKEN}`);
		}) as typeof fetch,
	}), "7", { kind: "pull", number: 91 });
	assert.equal(net.isError, true);
	assert.match(net.output, /Could not reach GitHub/);
	assert.equal(net.output.includes(TOKEN), false);
});
