// github_merge: merges a pull request in the GitHub repository in the Git remote setting, with the app's token. Only base main is allowed (github_open only opens into main; BUG-23).
// Only merge commits (never squash or rebase). Refused for fork pull requests,
// for a head that is not an agent/<name>-<task> branch, and unless the head sha is the one the caller checked and GitHub says the merge is clean.
// Needs a grant for the GitHub token in the chat's folder. Not replayed after a crash, same as github_open.
// The model gets the result text, never the token.
import { defineExtension, defineTool } from "@earendil-works/pi-durable";
import { obj, opt, str } from "@earendil-works/pi-schema";
import { GITHUB_TOKEN_SECRET } from "./git-push.js";
import { resolveGithubAccess, type GithubRepos } from "./github-repos.js";
import { GithubClient } from "./github-client.js";
import { AGENT_BRANCH } from "../../shared/git-branch.js";

export const GITHUB_MERGE_TOOL = "github_merge";

export type GithubMergeOptions = {
	getToken?: () => string | undefined;
	readSecret?: (name: string) => string | undefined;
	pairings?: () => GithubRepos;
	getRemoteUrl: () => string;
	granted: (conversationId: string, secretName: string) => boolean;
	fetchImpl?: typeof fetch;
};

export type MergeInput = { number: unknown; sha: unknown; repo?: unknown };
export type MergeResult = { output: string; isError: boolean };

const HEAD_PATTERN = AGENT_BRANCH;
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
	if (base !== "main") return "The pull request base must be main. Nothing was merged.";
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
	const access = resolveGithubAccess({ requestedRepo: input.repo, remoteUrl: opts.getRemoteUrl(), repos: opts.pairings?.() ?? {}, granted: (name) => opts.granted(conversationId, name), readSecret: (name) => opts.readSecret ? opts.readSecret(name) : name === GITHUB_TOKEN_SECRET ? opts.getToken?.() : undefined });
	if (!access.ok) return fail(access.error);
	const token = access.token;
	const repo = access.target.repo;
	const number = parsePullNumber(input.number);
	if (number === undefined) return fail("number must be a positive pull request number.");
	const expectedSha = parseExpectedSha(input.sha);
	if (!expectedSha) return fail("sha must be the 40-character head commit sha you checked with the pull request.");
	const client = new GithubClient({ getToken: () => token, fetchImpl: opts.fetchImpl });
	const base = `/repos/${repo.owner}/${repo.repo}`;

	try {
		const got = await client.request(`${base}/pulls/${number}`, { method: "GET" });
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
		const res = await client.request(`${base}/pulls/${number}/merge`, {
			method: "PUT",
			body: JSON.stringify({ merge_method: "merge", sha: expectedSha, commit_title: commitTitle(number, title) }),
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
			"Merge a pull request in a GitHub repository (into main), with a merge commit. repo is optional: an owner/repo name or https://github.com/owner/repo address; omit it for the repository in the Git remote setting. A repo paired with its own key (Settings > Git repos) is merged with that key and that key's folder grant; an unpaired repo is refused. " +
			"Only for open, non-draft pull requests from a branch of this repository (not a fork) whose head is an agent/<name>-<task> branch, " +
			"and only when GitHub reports mergeable=true and mergeable_state=clean. sha is required: the 40-hex-char head sha you checked; if the head has moved, the merge is refused. " +
			"Needs a grant for that repo's key in this folder; without one it says so. Only merge after typecheck and tests pass (advisory: this tool does not run or verify them).",
		parameters: obj({
			number: str({ minLength: 1, maxLength: 10 }),
			sha: str({ minLength: 40, maxLength: 40 }),
			repo: opt(str({ minLength: 1, maxLength: 300 })),
		}),
		async execute(args, api) {
			const r = await githubMerge(opts, String(api.conversationId), args as { number: string; sha: string });
			return { output: [{ type: "text" as const, text: r.output }], isError: r.isError };
		},
	});
	return defineExtension({ name: "github-merge", tools: [tool] });
}
