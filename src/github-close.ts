// github_close: closes an issue or a pull request in the GitHub repository in the Git remote setting, with the app's token.
// Needs a grant for github_repo_token in the chat's folder. Writes are not replayed after a crash (no replay flag),
// same as github_open/github_merge: a crash mid-call reports "interrupted" rather than closing blindly on replay.
// Closing never merges and never deletes the head branch. The model gets the URL, never the token.
import { defineExtension, defineTool } from "@earendil-works/pi-durable";
import { obj, opt, str } from "@earendil-works/pi-schema";
import { GITHUB_TOKEN_SECRET, NO_TOKEN } from "./git-push.js";
import { parseGithubRepo } from "./github-read.js";
import { parsePullNumber } from "./github-merge.js";
import { noGrantMessage } from "./secret-grants.js";

export const GITHUB_CLOSE_TOOL = "github_close";
export const CLOSE_COMMENT_LIMIT = 20000;

export type GithubCloseOptions = {
	getToken: () => string | undefined;
	getRemoteUrl: () => string;
	granted: (conversationId: string) => boolean;
	fetchImpl?: typeof fetch;
};

export type CloseInput = { kind: unknown; number: unknown; comment?: unknown };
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
	if (!opts.granted(conversationId)) return fail(noGrantMessage(GITHUB_TOKEN_SECRET));
	const token = opts.getToken();
	if (!token) return fail(NO_TOKEN);
	const repo = parseGithubRepo(opts.getRemoteUrl());
	if (!repo) return fail("The Git remote must be a https://github.com/owner/repo address. Set it in Git remote.");
	const problem = checkCloseInput(input);
	if (problem) return fail(problem);
	const kind = input.kind as CloseKind;
	const number = parsePullNumber(input.number)!;
	const label = kind === "pull" ? "pull request" : "issue";
	// A whitespace-only comment posts nothing; it is not an error.
	const comment = typeof input.comment === "string" && input.comment.trim() ? input.comment : undefined;
	const base = `https://api.github.com/repos/${repo.owner}/${repo.repo}`;
	const target = `${base}/${kind === "pull" ? "pulls" : "issues"}/${number}`;
	const headers = { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "user-agent": "pi-durable-web" };
	const doFetch = opts.fetchImpl ?? fetch;

	try {
		const got = await doFetch(target, { method: "GET", headers, redirect: "error" });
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
			const posted = await doFetch(`${base}/issues/${number}/comments`, {
				method: "POST",
				headers: { ...headers, "content-type": "application/json" },
				body: JSON.stringify({ body: comment }),
				redirect: "error",
			});
			const postedText = (await posted.text()).split(token).join("[redacted]");
			if (!posted.ok) return fail(`GitHub refused the closing comment (${posted.status}: ${postedText.slice(0, 300)}). Nothing was closed.`);
		}

		const res = await doFetch(target, {
			method: "PATCH",
			headers: { ...headers, "content-type": "application/json" },
			body: JSON.stringify({ state: "closed" }),
			redirect: "error",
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
			"Close an issue or a pull request in the GitHub repository in the Git remote setting. kind is issue or pull, and number is the item number. " +
			"An optional comment is posted first, so a stale item can say why it is closing (for example, superseded by another pull request). " +
			"Refuses items that are not open (already closed, or a pull request that already merged) and an issue-kind call on a pull request number. " +
			"Closing never merges and never deletes the head branch. Needs a grant for the GitHub token in this folder; without one it says so.",
		parameters: obj({
			kind: str({ minLength: 1, maxLength: 5 }),
			number: str({ minLength: 1, maxLength: 10 }),
			comment: opt(str({ maxLength: CLOSE_COMMENT_LIMIT })),
		}),
		async execute(args, api) {
			const r = await githubClose(opts, String(api.conversationId), args as CloseInput);
			return { output: [{ type: "text" as const, text: r.output }], isError: r.isError };
		},
	});
	return defineExtension({ name: "github-close", tools: [tool] });
}
