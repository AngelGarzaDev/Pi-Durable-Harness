// github_close: closes an issue or a pull request in the GitHub repository in the Git remote setting, with the app's token.
// Needs a grant for github_repo_token in the chat's folder. Writes are not replayed after a crash (no replay flag),
// same as github_open/github_merge: a crash mid-call reports "interrupted" rather than closing blindly on replay.
// Closing never merges and never deletes the head branch. The model gets the URL, never the token.
import { defineExtension, defineTool } from "@earendil-works/pi-durable";
import { obj, opt, str } from "@earendil-works/pi-schema";
import { GITHUB_TOKEN_SECRET } from "./git-push.js";
import { resolveGithubAccess, type GithubRepos } from "./github-repos.js";
import { parsePullNumber } from "./github-merge.js";
import { GithubClient } from "./github-client.js";

export const GITHUB_CLOSE_TOOL = "github_close";
export const CLOSE_COMMENT_LIMIT = 20000;

export type GithubCloseOptions = {
	getToken?: () => string | undefined;
	readSecret?: (name: string) => string | undefined;
	pairings?: () => GithubRepos;
	getRemoteUrl: () => string;
	granted: (conversationId: string, secretName: string) => boolean;
	fetchImpl?: typeof fetch;
};

export type CloseInput = { kind: unknown; number: unknown; comment?: unknown; repo?: unknown };
export type CloseResult = { output: string; isError: boolean };
export type CloseKind = "issue" | "pull";

// Checks the input before anything is sent. Returns the first problem, or undefined.
export function checkCloseInput(input: CloseInput): string | undefined {
	if (input.kind !== "issue" && input.kind !== "pull") return "kind must be issue or pull.";
	if (parsePullNumber(input.number) === undefined) return "number must be a positive issue or pull request number.";
	if (input.comment !== undefined && typeof input.comment !== "string") return "comment must be text.";
	if (typeof input.comment === "string" && input.comment.length > CLOSE_COMMENT_LIMIT) return `The closing comment is longer than ${CLOSE_COMMENT_LIMIT} characters.`;
	return undefined;
}

type ItemForClose = {
	state?: unknown;
	merged?: unknown;
	pull_request?: unknown;
};

// Checks the item GitHub returned before closing. Returns the first problem, or undefined.
// Only an open item can be closed: a merged pull request is already finished, a closed item needs nothing,
// and an issue-kind call aimed at a pull request number is refused (its issue object carries `pull_request`)
// so the caller retries with kind "pull" and gets the right endpoint.
export function checkItemForClose(kind: CloseKind, item: ItemForClose): string | undefined {
	const label = kind === "pull" ? "pull request" : "issue";
	if (kind === "issue" && item.pull_request !== undefined) return `That number is a pull request, not an issue. Use kind "pull" to close it.`;
	if (kind === "pull" && item.merged === true) return "The pull request is already merged; there is nothing to close.";
	if (item.state !== "open") return `The ${label} is already closed; there is nothing to close.`;
	return undefined;
}

// Returns the message with the token removed, cut to 300 characters.
function redactError(err: unknown, token: string | undefined): string {
	const raw = err instanceof Error ? err.message : String(err);
	const clean = token ? raw.split(token).join("[redacted]") : raw;
	return clean.slice(0, 300);
}

export async function githubClose(opts: GithubCloseOptions, conversationId: string, input: CloseInput): Promise<CloseResult> {
	const fail = (text: string): CloseResult => ({ output: text, isError: true });
	const access = resolveGithubAccess({ requestedRepo: input.repo, remoteUrl: opts.getRemoteUrl(), repos: opts.pairings?.() ?? {}, granted: (name) => opts.granted(conversationId, name), readSecret: (name) => opts.readSecret ? opts.readSecret(name) : name === GITHUB_TOKEN_SECRET ? opts.getToken?.() : undefined });
	if (!access.ok) return fail(access.error);
	const token = access.token;
	const repo = access.target.repo;
	const problem = checkCloseInput(input);
	if (problem) return fail(problem);
	const kind = input.kind as CloseKind;
	const number = parsePullNumber(input.number)!;
	const label = kind === "pull" ? "pull request" : "issue";
	// A whitespace-only comment posts nothing; it is not an error.
	const comment = typeof input.comment === "string" && input.comment.trim() ? input.comment : undefined;
	const client = new GithubClient({ getToken: () => token, fetchImpl: opts.fetchImpl });
	const base = `/repos/${repo.owner}/${repo.repo}`;
	const target = `${base}/${kind === "pull" ? "pulls" : "issues"}/${number}`;

	try {
		const got = await client.request(target, { method: "GET" });
		const getText = (await got.text()).split(token).join("[redacted]");
		if (!got.ok) return fail(`GitHub returned ${got.status}: ${getText.slice(0, 300)}`);
		let item: ItemForClose;
		try {
			item = JSON.parse(getText) as ItemForClose;
		} catch {
			return fail(`GitHub answered, but the reply was not JSON. Nothing was closed.`);
		}
		const itemProblem = checkItemForClose(kind, item);
		if (itemProblem) return fail(`${itemProblem} Nothing was closed.`);

		// The closing comment goes first, via the issues endpoint that serves both issues and PRs,
		// so the explanation lands before the item closes. A refused comment aborts the close.
		if (comment !== undefined) {
			const posted = await client.request(`${base}/issues/${number}/comments`, {
				method: "POST",
				body: JSON.stringify({ body: comment }),
			});
			const postedText = (await posted.text()).split(token).join("[redacted]");
			if (!posted.ok) return fail(`GitHub refused the closing comment (${posted.status}: ${postedText.slice(0, 300)}). Nothing was closed.`);
		}

		const res = await client.request(target, {
			method: "PATCH",
			body: JSON.stringify({ state: "closed" }),
		});
		const text = (await res.text()).split(token).join("[redacted]");
		if (!res.ok) return fail(`GitHub returned ${res.status}: ${text.slice(0, 300)}`);
		let url = "";
		try {
			const parsed = JSON.parse(text) as { state?: unknown; html_url?: unknown };
			if (parsed.state !== "closed") return fail(`GitHub did not confirm the close: ${text.slice(0, 300)}`);
			url = typeof parsed.html_url === "string" ? parsed.html_url : "";
		} catch {
			return fail(`GitHub answered, but the reply was not JSON. Check ${label} #${number} on GitHub; it may have been closed.`);
		}
		return { output: `Closed ${label} #${number}${url ? `: ${url}` : ""}.${comment !== undefined ? " Closing comment posted first." : ""}`, isError: false };
	} catch (err) {
		return fail(`Could not reach GitHub: ${redactError(err, token)}. Check ${label} #${number} on GitHub; it may have been closed.`);
	}
}

export function githubCloseExtension(opts: GithubCloseOptions) {
	const tool = defineTool({
		name: GITHUB_CLOSE_TOOL,
		description:
			"Close an issue or a pull request in a GitHub repository. repo is optional: an owner/repo name or https://github.com/owner/repo address; omit it for the repository in the Git remote setting. A repo paired with its own key (Settings > Git repos) is closed with that key and that key's folder grant; an unpaired repo is refused. kind is issue or pull, and number is the item number. " +
			"A non-blank optional comment is posted first, so a stale item can say why it is closing (for example, superseded by another pull request); if GitHub refuses that comment nothing is closed, and a whitespace-only comment is ignored. " +
			"Refuses items that are not open (already closed, or a pull request that already merged) and an issue-kind call on a pull request number. " +
			"Closing never merges and never deletes the head branch. Needs a grant for that repo's key in this folder; without one it says so.",
		parameters: obj({
			kind: str({ minLength: 1, maxLength: 5 }),
			number: str({ minLength: 1, maxLength: 10 }),
			comment: opt(str({ maxLength: CLOSE_COMMENT_LIMIT })),
			repo: opt(str({ minLength: 1, maxLength: 300 })),
		}),
		async execute(args, api) {
			const r = await githubClose(opts, String(api.conversationId), args as CloseInput);
			return { output: [{ type: "text" as const, text: r.output }], isError: r.isError };
		},
	});
	return defineExtension({ name: "github-close", tools: [tool] });
}
