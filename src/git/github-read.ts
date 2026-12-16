// github_read: GET-only access to the GitHub repository in the Git remote setting, with the app's token. Needs a grant
// for github_repo_token in the chat's folder. The model gets the response text, never the token.
import { defineExtension, defineTool } from "@earendil-works/pi-durable";
import { obj, str } from "@earendil-works/pi-schema";
import { GITHUB_TOKEN_SECRET, NO_TOKEN } from "./git-push.js";
import { noGrantMessage } from "../secrets/secret-grants.js";
import { GithubClient } from "./github-client.js";

export const GITHUB_READ_TOOL = "github_read";
export const GITHUB_READ_LIMIT = 20000;
export const READ_SEGMENTS = ["issues", "pulls", "contents", "commits", "branches", "releases"] as const;

export type GithubReadOptions = {
	getToken: () => string | undefined;
	getRemoteUrl: () => string;
	granted: (conversationId: string) => boolean;
	fetchImpl?: typeof fetch;
};

export type ReadResult = { output: string; isError: boolean };

// "https://github.com/owner/repo" or ".git" form. Anything else (other hosts, credentials, extra path) is undefined.
export function parseGithubRepo(url: string): { owner: string; repo: string } | undefined {
	const m = /^https:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/.exec(url.trim());
	return m ? { owner: m[1]!, repo: m[2]! } : undefined;
}

// Only the listed resources, plain characters, no "..". The path is joined to the API base, so nothing else can be reached.
export function checkReadPath(path: string): { ok: true; path: string } | { ok: false; error: string } {
	const clean = path.replace(/^\/+/, "");
	const first = clean.split(/[/?]/)[0] ?? "";
	if (!(READ_SEGMENTS as readonly string[]).includes(first)) return { ok: false, error: `The path must start with one of: ${READ_SEGMENTS.join(", ")}.` };
	if (!/^[A-Za-z0-9_.\-/?=&,+]+$/.test(clean) || clean.includes("..")) return { ok: false, error: "The path has characters that are not allowed." };
	return { ok: true, path: clean };
}

export async function githubRead(opts: GithubReadOptions, conversationId: string, path: string): Promise<ReadResult> {
	const fail = (text: string): ReadResult => ({ output: text, isError: true });
	if (!opts.granted(conversationId)) return fail(noGrantMessage(GITHUB_TOKEN_SECRET));
	const token = opts.getToken();
	if (!token) return fail(NO_TOKEN);
	const repo = parseGithubRepo(opts.getRemoteUrl());
	if (!repo) return fail("The Git remote must be a https://github.com/owner/repo address. Set it in Git remote.");
	const checked = checkReadPath(path);
	if (!checked.ok) return fail(checked.error);
	const client = new GithubClient({ getToken: () => token, fetchImpl: opts.fetchImpl });
	const res = await client.request(`/repos/${repo.owner}/${repo.repo}/${checked.path}`);
	let body = (await res.text()).split(token).join("[redacted]");
	if (!res.ok) return fail(`GitHub returned ${res.status}: ${body.slice(0, 300)}`);
	if (body.length > GITHUB_READ_LIMIT) body = `${body.slice(0, GITHUB_READ_LIMIT)}\n[truncated at ${GITHUB_READ_LIMIT} characters]`;
	return { output: body, isError: false };
}

export function githubReadExtension(opts: GithubReadOptions) {
	const tool = defineTool({
		name: GITHUB_READ_TOOL,
		description:
			"Read the GitHub repository in the Git remote setting (read only). path must start with one of issues, pulls, contents, commits, branches or releases, followed by any subpath/query using only letters, digits and _.-/?=&,+ (no ..), max 300 chars (e.g. issues?state=open, pulls/12, contents/README.md). Replies are truncated at 20,000 chars. " +
			"Needs a grant for the GitHub token in this folder; without one it says so.",
		parameters: obj({ path: str({ minLength: 1, maxLength: 300 }) }),
		replay: "safe",
		async execute(args, api) {
			const r = await githubRead(opts, String(api.conversationId), args.path);
			return { output: [{ type: "text" as const, text: r.output }], isError: r.isError };
		},
	});
	return defineExtension({ name: "github-read", tools: [tool] });
}
