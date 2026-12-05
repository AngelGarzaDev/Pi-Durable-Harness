// github_merge: merges a pull request into a branch (never into main) in the GitHub repository in the Git remote setting, with the app's token.
// Only merge commits (never squash or rebase). Refused for base main (merges into main are done by the person), for fork pull requests,
// for a head that is not an agent/<name>-<task> branch, and unless the head sha is the one the caller checked and GitHub says the merge is clean.
// Needs a grant for the GitHub token in the chat's folder. Not replayed after a crash, same as github_open.
// The model gets the result text, never the token.
import { defineExtension, defineTool } from "@earendil-works/pi-durable";
import { obj, str } from "@earendil-works/pi-schema";
import { GITHUB_TOKEN_SECRET, NO_TOKEN } from "./git-push.js";
import { parseGithubRepo } from "./github-read.js";
import { noGrantMessage } from "./secret-grants.js";

export const GITHUB_MERGE_TOOL = "github_merge";
export const MERGE_INTO_MAIN_REFUSAL = "Merges into main are refused by this tool. The person merges into main.";

export type GithubMergeOptions = {
	getToken: () => string | undefined;
	getRemoteUrl: () => string;
	granted: (conversationId: string) => boolean;
	fetchImpl?: typeof fetch;
};

export type MergeInput = { number: unknown; sha: unknown };
export type MergeResult = { output: string; isError: boolean };

const HEAD_PATTERN = /^agent\/[a-z0-9]+(-[a-z0-9]+)+$/;
const SHA_PATTERN = /^[0-9a-f]{40}$/;

// Parses the pull request number. Returns undefined when it is not a positive integer.
export function parsePullNumber(value: unknown): number | undefined {
	const n = typeof value === "number" ? value : typeof value === "string" && /^\d+$/.test(value.trim()) ? Number(value) : NaN;
	return Number.isInteger(n) && n > 0 ? n : undefined;
}

// Parses the commit sha the caller checked. Returns undefined unless it is 40 hex characters.
export function parseExpectedSha(value: unknown): string | undefined {
	const s = typeof value === "string" ? value.trim().toLowerCase() : "";
	return SHA_PATTERN.test(s) ? s : undefined;
}

// Builds the merge commit title. The PR title is untrusted text: control characters (newlines included) become spaces.
export function commitTitle(number: number, prTitle: string): string {
	return `Merge pull request #${number}: ${prTitle.replace(/[\u0000-\u001f\u007f]+/g, " ").trim()}`.slice(0, 256);
}

type PullForMerge = {
	state?: unknown;
	merged?: unknown;
	draft?: unknown;
	mergeable?: unknown;
	mergeable_state?: unknown;
	base?: { ref?: unknown; repo?: { full_name?: unknown } | null };
	head?: { ref?: unknown; sha?: unknown; repo?: { full_name?: unknown } | null };
};

// Checks the pull request before merging. Returns the first problem, or undefined.
// expectedSha is the head commit the caller reviewed; the merge is refused unless the PR head is exactly that commit.
export function checkPullForMerge(pull: PullForMerge, expectedSha: string | undefined): string | undefined {
	if (pull.state !== "open") return "The pull request is not open.";
	if (pull.merged === true) return "The pull request is already merged.";
	if (pull.draft === true) return "The pull request is a draft and cannot be merged.";
	const base = typeof pull.base?.ref === "string" ? pull.base.ref : "";
	if (!base) return "The pull request has no base branch.";
	if (base === "main") return MERGE_INTO_MAIN_REFUSAL;
	const baseRepo = typeof pull.base?.repo?.full_name === "string" ? pull.base.repo.full_name : "";
	const headRepo = typeof pull.head?.repo?.full_name === "string" ? pull.head.repo.full_name : "";
	if (!baseRepo || baseRepo !== headRepo) return "The pull request comes from a fork. Only branches of this repository can be merged.";
	const head = typeof pull.head?.ref === "string" ? pull.head.ref : "";
	if (!HEAD_PATTERN.test(head)) return "The pull request head must be an agent/<name>-<task> branch.";
	const headSha = typeof pull.head?.sha === "string" ? pull.head.sha.toLowerCase() : "";
	const want = expectedSha?.toLowerCase() ?? "";
	if (!want) return "The merge needs the head sha you checked (sha). Nothing was merged.";
	if (!headSha) return "GitHub did not report the head sha. Nothing was merged.";
	if (headSha !== want) return `The pull request head moved to ${headSha}, not the sha you checked (${want}). Review it again, then retry. Nothing was merged.`;
	if (pull.mergeable !== true || pull.mergeable_state !== "clean") {
		return `GitHub does not report the pull request as cleanly mergeable (mergeable_state: ${String(pull.mergeable_state ?? "unknown")}). Nothing was merged.`;
	}
	return undefined;
}

// Returns the message with the token removed, cut to 300 characters.
function redactError(err: unknown, token: string | undefined): string {
	const raw = err instanceof Error ? err.message : String(err);
	const clean = token ? raw.split(token).join("[redacted]") : raw;
	return clean.slice(0, 300);
}

export async function githubMerge(opts: GithubMergeOptions, conversationId: string, input: MergeInput): Promise<MergeResult> {
	const fail = (text: string): MergeResult => ({ output: text, isError: true });
	if (!opts.granted(conversationId)) return fail(noGrantMessage(GITHUB_TOKEN_SECRET));
	const token = opts.getToken();
	if (!token) return fail(NO_TOKEN);
	const repo = parseGithubRepo(opts.getRemoteUrl());
	if (!repo) return fail("The Git remote must be a https://github.com/owner/repo address. Set it in Git remote.");
	const number = parsePullNumber(input.number);
	if (number === undefined) return fail("number must be a positive pull request number.");
	const expectedSha = parseExpectedSha(input.sha);
	if (!expectedSha) return fail("sha must be the 40-character head commit sha you checked with the pull request.");
	const base = `https://api.github.com/repos/${repo.owner}/${repo.repo}`;
	const headers = { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "user-agent": "pi-durable-web" };
	const doFetch = opts.fetchImpl ?? fetch;

	try {
		const got = await doFetch(`${base}/pulls/${number}`, { method: "GET", headers, redirect: "error" });
		const getText = (await got.text()).split(token).join("[redacted]");
		if (!got.ok) return fail(`GitHub returned ${got.status}: ${getText.slice(0, 300)}`);
		let pull: Record<string, unknown>;
		try {
			pull = JSON.parse(getText) as Record<string, unknown>;
		} catch {
			return fail("GitHub answered, but the reply was not JSON. Nothing was merged.");
		}
		const problem = checkPullForMerge(pull as PullForMerge, expectedSha);
		if (problem) return fail(problem);
		const title = typeof pull.title === "string" ? pull.title : "";

		// Pinned to the head commit that was checked: a branch that moved in the meantime is not merged.
		const res = await doFetch(`${base}/pulls/${number}/merge`, {
			method: "PUT",
			headers: { ...headers, "content-type": "application/json" },
			body: JSON.stringify({ merge_method: "merge", sha: expectedSha, commit_title: commitTitle(number, title) }),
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
		const baseRef = String((pull.base as { ref?: unknown }).ref);
		return { output: `Merged pull request #${number} into ${baseRef} with a merge commit${mergeSha ? ` (${mergeSha})` : ""}.`, isError: false };
	} catch (err) {
		return fail(`Could not reach GitHub: ${redactError(err, token)}. Nothing was merged.`);
	}
}

export function githubMergeExtension(opts: GithubMergeOptions) {
	const tool = defineTool({
		name: GITHUB_MERGE_TOOL,
		description:
			"Merge a pull request into a branch (never into main) in the GitHub repository in the Git remote setting, with a merge commit. " +
			"Merges into main are refused: the person merges into main. " +
			"Only for open, non-draft pull requests from a branch of this repository (not a fork) whose head is an agent/<name>-<task> branch, " +
			"and only when GitHub reports the merge as clean. sha is required: the head commit sha you checked; if the head has moved, the merge is refused. " +
			"Needs a grant for the GitHub token in this folder; without one it says so. Only merge after typecheck and tests pass.",
		parameters: obj({
			number: str({ minLength: 1, maxLength: 10 }),
			sha: str({ minLength: 40, maxLength: 40 }),
		}),
		async execute(args, api) {
			const r = await githubMerge(opts, String(api.conversationId), args as { number: string; sha: string });
			return { output: [{ type: "text" as const, text: r.output }], isError: r.isError };
		},
	});
	return defineExtension({ name: "github-merge", tools: [tool] });
}
