// github_merge: merges a pull request into main in the GitHub repository in the Git remote setting, with the app's token.
// Only merge commits (never squash or rebase), only into main, and only for pull requests whose head is an agent/<name>-<task> branch.
// Needs a grant for the GitHub token in the chat's folder. Not replayed after a crash, same as github_open.
// The model gets the result text, never the token.
import { defineExtension, defineTool } from "@earendil-works/pi-durable";
import { obj, str } from "@earendil-works/pi-schema";
import { GITHUB_TOKEN_SECRET, NO_TOKEN } from "./git-push.js";
import { parseGithubRepo } from "./github-read.js";
import { noGrantMessage } from "./secret-grants.js";

export const GITHUB_MERGE_TOOL = "github_merge";

export type GithubMergeOptions = {
	getToken: () => string | undefined;
	getRemoteUrl: () => string;
	granted: (conversationId: string) => boolean;
	fetchImpl?: typeof fetch;
};

export type MergeResult = { output: string; isError: boolean };

const HEAD_PATTERN = /^agent\/[a-z0-9]+(-[a-z0-9]+)+$/;

// Parses the pull request number. Returns undefined when it is not a positive integer.
export function parsePullNumber(value: unknown): number | undefined {
	const n = typeof value === "number" ? value : typeof value === "string" && /^\d+$/.test(value.trim()) ? Number(value) : NaN;
	return Number.isInteger(n) && n > 0 ? n : undefined;
}

// Checks the pull request before merging. Returns the first problem, or undefined.
export function checkPullForMerge(pull: { state?: unknown; merged?: unknown; draft?: unknown; base?: { ref?: unknown }; head?: { ref?: unknown } }): string | undefined {
	if (pull.state !== "open") return "The pull request is not open.";
	if (pull.merged === true) return "The pull request is already merged.";
	if (pull.draft === true) return "The pull request is a draft and cannot be merged.";
	if (pull.base?.ref !== "main") return "The pull request base must be main.";
	const head = typeof pull.head?.ref === "string" ? pull.head.ref : "";
	if (!HEAD_PATTERN.test(head)) return "The pull request head must be an agent/<name>-<task> branch.";
	return undefined;
}

export async function githubMerge(opts: GithubMergeOptions, conversationId: string, input: { number: unknown }): Promise<MergeResult> {
	const fail = (text: string): MergeResult => ({ output: text, isError: true });
	if (!opts.granted(conversationId)) return fail(noGrantMessage(GITHUB_TOKEN_SECRET));
	const token = opts.getToken();
	if (!token) return fail(NO_TOKEN);
	const repo = parseGithubRepo(opts.getRemoteUrl());
	if (!repo) return fail("The Git remote must be a https://github.com/owner/repo address. Set it in Git remote.");
	const number = parsePullNumber(input.number);
	if (number === undefined) return fail("number must be a positive pull request number.");
	const base = `https://api.github.com/repos/${repo.owner}/${repo.repo}`;
	const headers = { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "user-agent": "pi-durable-web" };
	const doFetch = opts.fetchImpl ?? fetch;

	const got = await doFetch(`${base}/pulls/${number}`, { method: "GET", headers, redirect: "error" });
	const getText = (await got.text()).split(token).join("[redacted]");
	if (!got.ok) return fail(`GitHub returned ${got.status}: ${getText.slice(0, 300)}`);
	let pull: Record<string, unknown>;
	try {
		pull = JSON.parse(getText) as Record<string, unknown>;
	} catch {
		return fail("GitHub answered, but the reply was not JSON. Nothing was merged.");
	}
	const problem = checkPullForMerge(pull as Parameters<typeof checkPullForMerge>[0]);
	if (problem) return fail(problem);
	const head = (pull.head as { sha?: unknown }).sha;
	const title = typeof pull.title === "string" ? pull.title : "";

	// Pin the merge to the head commit we just checked, so a branch that moved in the meantime is not merged.
	const res = await doFetch(`${base}/pulls/${number}/merge`, {
		method: "PUT",
		headers: { ...headers, "content-type": "application/json" },
		body: JSON.stringify({ merge_method: "merge", sha: head, commit_title: `Merge pull request #${number}: ${title}`.slice(0, 256) }),
		redirect: "error",
	});
	const text = (await res.text()).split(token).join("[redacted]");
	if (!res.ok) return fail(`GitHub returned ${res.status}: ${text.slice(0, 300)}`);
	let mergeSha = "";
	try {
		const parsed = JSON.parse(text) as { sha?: unknown; merged?: unknown };
		if (parsed.merged !== true) return fail(`GitHub did not confirm the merge: ${text.slice(0, 300)}`);
		mergeSha = typeof parsed.sha === "string" ? parsed.sha : "";
	} catch {
		return fail("GitHub answered, but the reply was not JSON. Check pull request #" + number + " on GitHub.");
	}
	return { output: `Merged pull request #${number} into main with a merge commit${mergeSha ? ` (${mergeSha})` : ""}.`, isError: false };
}

export function githubMergeExtension(opts: GithubMergeOptions) {
	const tool = defineTool({
		name: GITHUB_MERGE_TOOL,
		description:
			"Merge a pull request into main in the GitHub repository in the Git remote setting, with a merge commit. " +
			"Only for open, non-draft pull requests whose head is an agent/<name>-<task> branch. " +
			"Needs a grant for the GitHub token in this folder; without one it says so. Only merge after typecheck and tests pass.",
		parameters: obj({
			number: str({ minLength: 1, maxLength: 10 }),
		}),
		async execute(args, api) {
			const r = await githubMerge(opts, String(api.conversationId), args as { number: string });
			return { output: [{ type: "text" as const, text: r.output }], isError: r.isError };
		},
	});
	return defineExtension({ name: "github-merge", tools: [tool] });
}
