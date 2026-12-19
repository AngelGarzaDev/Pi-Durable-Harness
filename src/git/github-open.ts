// github_open: opens an issue or a pull request in the GitHub repository in the Git remote setting, with the app's token.
// Needs a grant for github_repo_token in the chat's folder. Writes are not replayed after a crash (no replay flag):
// a crash mid-call reports "interrupted", so a second issue is never opened by accident. The model gets the URL, never the token.
import { defineExtension, defineTool } from "@earendil-works/pi-durable";
import { obj, opt, str } from "@earendil-works/pi-schema";
import { GITHUB_TOKEN_SECRET } from "./git-push.js";
import { resolveGithubAccess, type GithubRepos } from "./github-repos.js";
import { GithubClient } from "./github-client.js";
import { AGENT_BRANCH } from "../../shared/git-branch.js";

export const GITHUB_OPEN_TOOL = "github_open";
export const OPEN_TITLE_LIMIT = 256;
export const OPEN_BODY_LIMIT = 20000;

export type GithubOpenOptions = {
	getToken?: () => string | undefined;
	readSecret?: (name: string) => string | undefined;
	pairings?: () => GithubRepos;
	getRemoteUrl: () => string;
	granted: (conversationId: string, secretName: string) => boolean;
	fetchImpl?: typeof fetch;
};

export type OpenInput = { kind: "issue" | "pull"; title: string; body?: string; head?: string; base?: string; repo?: unknown };
export type OpenResult = { output: string; isError: boolean };

// Checks the input before anything is sent. Returns the first problem, or undefined.
export function checkOpenInput(input: OpenInput): string | undefined {
	if (input.kind !== "issue" && input.kind !== "pull") return "kind must be issue or pull.";
	if (!input.title.trim()) return "The title is empty.";
	if (input.title.length > OPEN_TITLE_LIMIT) return `The title is longer than ${OPEN_TITLE_LIMIT} characters.`;
	if ((input.body ?? "").length > OPEN_BODY_LIMIT) return `The body is longer than ${OPEN_BODY_LIMIT} characters.`;
	if (input.kind === "pull") {
		if (!input.head || !AGENT_BRANCH.test(input.head)) return "A pull request head must be an agent/<name>-<task> branch.";
		const base = input.base ?? "main";
		if (base !== "main") return "A pull request base must be main.";
	}
	return undefined;
}

export async function githubOpen(opts: GithubOpenOptions, conversationId: string, input: OpenInput): Promise<OpenResult> {
	const fail = (text: string): OpenResult => ({ output: text, isError: true });
	const access = resolveGithubAccess({ requestedRepo: input.repo, remoteUrl: opts.getRemoteUrl(), repos: opts.pairings?.() ?? {}, granted: (name) => opts.granted(conversationId, name), readSecret: (name) => opts.readSecret ? opts.readSecret(name) : name === GITHUB_TOKEN_SECRET ? opts.getToken?.() : undefined });
	if (!access.ok) return fail(access.error);
	const token = access.token;
	const repo = access.target.repo;
	const problem = checkOpenInput(input);
	if (problem) return fail(problem);
	const client = new GithubClient({ getToken: () => token, fetchImpl: opts.fetchImpl });
	const payload = input.kind === "issue"
		? { path: "/issues", json: { title: input.title, body: input.body ?? "" } }
		: { path: "/pulls", json: { title: input.title, body: input.body ?? "", head: input.head, base: "main" } };
	const res = await client.request(`/repos/${repo.owner}/${repo.repo}${payload.path}`, {
		method: "POST",
		body: JSON.stringify(payload.json),
	});
	const text = (await res.text()).split(token).join("[redacted]");
	if (!res.ok) return fail(`GitHub returned ${res.status}: ${text.slice(0, 300)}`);
	let url = "";
	let number = 0;
	try {
		const parsed = JSON.parse(text) as { html_url?: unknown; number?: unknown };
		url = typeof parsed.html_url === "string" ? parsed.html_url : "";
		number = typeof parsed.number === "number" ? parsed.number : 0;
	} catch {
		return fail("GitHub answered, but the reply was not JSON. The item may have been created; check the repository.");
	}
	return { output: `Opened ${input.kind === "issue" ? "issue" : "pull request"} #${number}: ${url}`, isError: false };
}

export function githubOpenExtension(opts: GithubOpenOptions) {
	const tool = defineTool({
		name: GITHUB_OPEN_TOOL,
		description:
			"Open an issue or a pull request in a GitHub repository. repo is optional: an owner/repo name or https://github.com/owner/repo address; omit it for the repository in the Git remote setting. A repo paired with its own key (Settings > Git repos) is written with that key and that key's folder grant; an unpaired repo is refused. kind is issue or pull. " +
			"For a pull, head (required) must be an agent/<name>-<task> branch that is already on GitHub and base must be omitted or main; head/base are ignored for issues. If GitHub's reply is not JSON the item may have been created — check the repository before retrying. " +
			"Needs a grant for that repo's key in this folder; without one it says so. Nothing is merged by this tool.",
		parameters: obj({
			kind: str({ minLength: 1, maxLength: 5 }),
			title: str({ minLength: 1, maxLength: OPEN_TITLE_LIMIT }),
			body: opt(str({ maxLength: OPEN_BODY_LIMIT })),
			head: opt(str({ minLength: 1, maxLength: 80 })),
			base: opt(str({ minLength: 1, maxLength: 20 })),
			repo: opt(str({ minLength: 1, maxLength: 300 })),
		}),
		async execute(args, api) {
			const r = await githubOpen(opts, String(api.conversationId), args as OpenInput);
			return { output: [{ type: "text" as const, text: r.output }], isError: r.isError };
		},
	});
	return defineExtension({ name: "github-open", tools: [tool] });
}
