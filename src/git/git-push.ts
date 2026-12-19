// The app's side of the approval-gated push. The app holds the GitHub token (from the secret store), the runner never
// sees it. Steps: ask the runner (or a checkout on a remote SSH host, see portal-bundle.ts) for a bundle of a branch
// (main or agent/<name>-<task>), check it, list what it would send, and push only after approval.
// The token goes to git through GIT_CONFIG_* environment variables: never on the command line, in a file or in logs.
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checkBranch, checkBundleHeads, tokenGitConfig, checkFastForward, EMPTY_TREE, MAX_LISTED_COMMITS, parseLog, parseNameStatus, PUSH_BRANCH, refFor, type CommitLine, type NameStatus } from "./git-policy.js";
import { checkRemoteSource, type RemoteSource } from "../secrets/portal-bundle.js";
import { writeJsonAtomic } from "../lib/json-file.js";
import { normalizeRepoDirectory } from "../../shared/confine.js";
import { RunnerClient } from "../lib/runner-client.js";
import { normalizeRepo, resolveGithubTarget, type GithubRepos, type GithubTarget } from "./github-repos.js";

export const GITHUB_TOKEN_SECRET = "github_repo_token";
// The missing-token message for one secret name (the legacy name keeps the original wording byte-for-byte).
export function noTokenMessage(secretName: string): string {
	return `No GitHub token is set. Add it in Secrets as ${secretName}.`;
}
export const NO_TOKEN = noTokenMessage(GITHUB_TOKEN_SECRET);

// source, when set, is "<host>:<path>" of the remote SSH checkout the bundle came from (see portal-bundle.ts).
export type Proposal = { id: string; branch: string; tip: string; directory?: string; remoteTip?: string; remoteUrl?: string; repoKey?: string; secretName?: string; source?: string; commitCount: number; commits: CommitLine[]; files: NameStatus[] };
export type PushOutcome = { ok: true; message: string } | { ok: false; error: string };

export type PushServiceOptions = {
	dataDir: string;
	runnerUrl: string;
	runnerToken: string;
	// Fallback remote (GIT_REMOTE_URL). The remote set in the browser wins when present.
	remoteUrl: string;
	getRemoteUrl?: () => string;
	// Returns the legacy GitHub token from the secret store, or undefined when none is set. Kept for
	// existing callers/tests; new wiring passes readSecret.
	getToken?: () => string | undefined;
	// Returns a named secret's value from the secret store (repo pairings name their keys). Wins over getToken.
	readSecret?: (name: string) => string | undefined;
	// The repo -> secret-name pairings (src/git/github-repos.ts). Absent means no pairings (legacy behavior).
	pairings?: () => GithubRepos;
	fetchImpl?: typeof fetch;
	// Bundles a branch in a checkout on a remote SSH host and returns the bundle bytes (wired to the portal in
	// harness.ts; src/secrets/portal-bundle.ts). Undefined when remote hosts are not configured: a remote proposal is refused.
	remoteBundle?: (host: string, path: string, branch: string) => Promise<Buffer>;
};

export class GitPushService {
	private readonly dir: string;
	private readonly mirror: string;
	private readonly client: RunnerClient;
	// Serialises mirror mutations (propose/push). Concurrent calls would race on the shared mirror:
	// ensureMirror re-points origin, and each proposal fetches into refs/bundles/<id> and then deletes it.
	private queue: Promise<unknown> = Promise.resolve();
	// The secret + remote the current propose/push resolves to. Set at the start of proposeInner/pushInner and
	// read by gitRaw/env/clean; safe because propose/push are serialised through the queue above.
	private activeSecretName: string = GITHUB_TOKEN_SECRET;
	private activeRemoteUrl = "";

	private serial<T>(fn: () => Promise<T>): Promise<T> {
		const run = this.queue.then(fn, fn);
		this.queue = run.then(() => undefined, () => undefined);
		return run;
	}

	private remote(): string {
		return this.opts.getRemoteUrl?.() || this.opts.remoteUrl;
	}

	private readSecret(name: string): string | undefined {
		if (this.opts.readSecret) return this.opts.readSecret(name);
		return name === GITHUB_TOKEN_SECRET ? this.opts.getToken?.() : undefined;
	}

	// Which repo + secret a push would use: an explicit paired repo, else the pairing (if any) for the default
	// remote's repo, else the legacy pair. Used by the tool to grant-check before proposing.
	targetFor(requestedRepo?: string): GithubTarget {
		return resolveGithubTarget({ requestedRepo, remoteUrl: this.remote(), repos: this.opts.pairings?.() ?? {} });
	}

	constructor(private readonly opts: PushServiceOptions) {
		this.dir = join(opts.dataDir, "pushes");
		this.mirror = join(opts.dataDir, "git-mirror.git");
		this.client = new RunnerClient({ baseUrl: opts.runnerUrl, token: opts.runnerToken, fetchImpl: opts.fetchImpl });
	}

	// Asks the runner (or, with `remote`, a checkout on a remote SSH host) for a bundle, checks it and lists what it
	// would send. Nothing is pushed here. `id` is the approval's id (memoized by the tool), so a rerun writes the same files.
	async propose(id: string, branch: unknown = PUSH_BRANCH, folder = "", directory = "", remote?: RemoteSource, repo?: string): Promise<{ ok: true; proposal: Proposal } | { ok: false; error: string }> {
		return this.serial(() => this.proposeInner(id, branch, folder, directory, remote, repo));
	}

	private async proposeInner(id: string, branch: unknown = PUSH_BRANCH, folder = "", directory = "", remote?: RemoteSource, repo?: string): Promise<{ ok: true; proposal: Proposal } | { ok: false; error: string }> {
		const policy = checkBranch(branch);
		if (!policy.ok) return policy;
		const name = branch as string;
		const dir = normalizeRepoDirectory(directory);
		if (dir === undefined) return { ok: false, error: "Directory must be a relative path inside the chat folder (for example \"Pi-Durable-Harness\"), with no absolute path or \"..\" segments." };
		if (remote && dir !== "") return { ok: false, error: "directory cannot be used with a remote SSH source (host/remotePath); omit directory or omit host/remotePath." };
		if (!/^[0-9a-f-]{36}$/.test(id)) return { ok: false, error: "Bad push id." };
		let source: string | undefined;
		if (remote) {
			const checked = checkRemoteSource(remote.host, remote.path);
			if (!checked.ok) return checked;
			if (!this.opts.remoteBundle) return { ok: false, error: "Pushing from a remote SSH host is not available: remote hosts are not configured." };
			source = `${checked.source.host}:${checked.source.path}`;
		}
		if (repo === undefined && !this.remote()) return { ok: false, error: "No git remote is set. Enter it under Settings, Git remote." };
		const resolved = this.targetFor(repo);
		// Legacy fallback: a non-GitHub remote (the local-path origins used by the tests and local dev) was
		// accepted before pairings existed. Keep it working with the legacy token and the raw remote; the token
		// is still only offered to github.com over https (tokenGitConfig), so this cannot leak it.
		const target: GithubTarget = resolved.ok ? resolved : repo === undefined && this.remote() ? { ok: true, repo: { owner: "", repo: "", key: "", remoteUrl: this.remote() }, remoteUrl: this.remote(), secretName: GITHUB_TOKEN_SECRET, explicit: false } : resolved;
		if (!target.ok) return { ok: false, error: target.error };
		const remoteUrl = target.remoteUrl;
		this.activeSecretName = target.secretName;
		this.activeRemoteUrl = remoteUrl;
		if (!this.readSecret(target.secretName)) return { ok: false, error: noTokenMessage(target.secretName) };
		mkdirSync(this.dir, { recursive: true });
		const bundlePath = join(this.dir, `${id}.bundle`);
		let bytes: Buffer;
		if (remote) {
			try {
				bytes = await this.opts.remoteBundle!(remote.host, remote.path, name);
			} catch (error) {
				return { ok: false, error: this.clean(error instanceof Error ? error.message : String(error)) };
			}
		} else {
			let r: Response;
			try {
				r = await this.client.request("/v1/git/bundle", {
					method: "POST",
					headers: { authorization: `Bearer ${this.opts.runnerToken}`, "content-type": "application/json" },
					body: JSON.stringify({ branch: name, folder, ...(dir ? { directory: dir } : {}) }),
				});
			} catch {
				return { ok: false, error: "Could not reach the runner." };
			}
			if (!r.ok) {
				const body = (await r.json().catch(() => ({}))) as { error?: string };
				return { ok: false, error: body.error ?? "The runner refused to make a bundle." };
			}
			bytes = Buffer.from(await r.arrayBuffer());
		}
		writeFileSync(bundlePath, bytes);
		try {
			const tip = await this.inspectBundle(bundlePath, name);
			if (typeof tip !== "string") return { ok: false, error: tip.error };
			await this.ensureMirror();
			await this.git(["fetch", "--quiet", bundlePath, `${refFor(name)}:refs/bundles/${id}`]);
			const remoteTip = await this.fetchRemoteBranch(name);
			const ancestor = remoteTip === undefined ? true : await this.isAncestor(remoteTip, tip);
			const ff = checkFastForward(remoteTip, tip, ancestor);
			if (!ff.ok) return ff;
			// The base is what origin already has: the branch's own tip, or for a new branch the merge-base with origin main.
			// Without it, a new branch would count its whole history (the root included).
			const base = remoteTip ?? (await this.newBranchBase(tip));
			const range = base === undefined ? [tip] : [`${base}..${tip}`];
			const log = await this.git(["log", `--format=%H%x1f%an%x1f%s%x1e`, `-n`, String(MAX_LISTED_COMMITS), ...range]);
			const count = Number((await this.git(["rev-list", "--count", ...range])).trim());
			const commits = parseLog(log);
			// The list and the count must agree. If they differ, the prompt would show something other than what is pushed.
			if (commits.length !== Math.min(count, MAX_LISTED_COMMITS)) return { ok: false, error: "Could not list the commits to push; nothing was sent for approval." };
			const files = await this.git(["diff", "--name-status", "-z", base ?? EMPTY_TREE, tip]);
			const proposal: Proposal = {
				id,
				branch: name,
				tip,
				directory: dir,
				remoteTip,
				remoteUrl,
				// Pin the repo key only for an explicit repo or a paired (non-legacy) secret: an unpaired legacy
				// proposal must take pushInner's legacy branch, not the explicit branch that demands a pairing.
				...(target.repo.key && (target.explicit || target.secretName !== GITHUB_TOKEN_SECRET) ? { repoKey: target.repo.key } : {}),
				secretName: target.secretName,
				...(source ? { source } : {}),
				commitCount: count,
				commits,
				files: parseNameStatus(files),
			};
			writeJsonAtomic(join(this.dir, `${id}.json`), proposal);
			return { ok: true, proposal };
		} catch (error) {
			return { ok: false, error: this.clean(error instanceof Error ? error.message : String(error)) };
		} finally {
			rmSync(bundlePath, { force: true });
			// The proposal is listed from `tip` and the JSON is written, so the bundle ref is no longer
			// needed; the objects stay in the mirror until gc. Deleting it keeps the mirror bounded.
			await this.git(["update-ref", "-d", `refs/bundles/${id}`]).catch(() => undefined);
		}
	}

	// Pushes the proposal's tip to origin's branch. Re-checks the fast-forward rule against the current origin branch first.
	async push(id: string): Promise<PushOutcome> {
		return this.serial(() => this.pushInner(id));
	}

	private async pushInner(id: string): Promise<PushOutcome> {
		const file = join(this.dir, `${id}.json`);
		if (!/^[0-9a-f-]{36}$/.test(id) || !existsSync(file)) return { ok: false, error: "This push is no longer pending." };
		try {
			// Inside the try: a truncated/corrupt proposal (crash mid-write before atomicity) fails
			// cleanly here and the finally discard removes it instead of orphaning it.
			const proposal = JSON.parse(readFileSync(file, "utf8")) as Proposal;
			const branch = proposal.branch ?? PUSH_BRANCH;
			// The push goes where the proposal was made for. If the remote setting (or the repo's pairing)
			// changed since, refuse and make the caller propose again, rather than pushing to a different origin
			// or with a different repo's key. Legacy proposals pin no secret name: they mean the legacy token.
			const wantSecret = proposal.secretName ?? GITHUB_TOKEN_SECRET;
			let changed = false;
			if (proposal.remoteUrl) {
				if (proposal.repoKey) {
					// An explicit or paired repo: the pairing must still resolve to the same key + secret. Compare
					// normalised keys, not raw URLs (the settings remote may omit the ".git" suffix).
					const expected = this.targetFor(proposal.repoKey);
					changed = !expected.ok || normalizeRepo(proposal.remoteUrl)?.key !== proposal.repoKey || expected.secretName !== wantSecret;
				} else if (wantSecret !== GITHUB_TOKEN_SECRET) {
					const expected = this.targetFor(undefined);
					changed = !expected.ok || expected.remoteUrl !== proposal.remoteUrl || expected.secretName !== wantSecret;
				} else {
					// Legacy proposal: same secret through the default resolution when it resolves;
					// a raw-remote fallback proposal (local path) compares the raw remote, as before pairings.
					const expected = this.targetFor(undefined);
					changed = expected.ok ? expected.remoteUrl !== proposal.remoteUrl || expected.secretName !== wantSecret : proposal.remoteUrl !== this.remote();
				}
			}
			if (changed) return { ok: false, error: "The git remote changed since this push was proposed; propose it again." };
			this.activeSecretName = wantSecret;
			this.activeRemoteUrl = proposal.remoteUrl ?? this.remote();
			await this.ensureMirror();
			const remoteTip = await this.fetchRemoteBranch(branch);
			const ancestor = remoteTip === undefined ? true : await this.isAncestor(remoteTip, proposal.tip);
			const ff = checkFastForward(remoteTip, proposal.tip, ancestor);
			if (!ff.ok) return ff;
			await this.git(["push", "--quiet", "origin", `${proposal.tip}:${refFor(branch)}`], true);
			return { ok: true, message: `Pushed ${proposal.commitCount} commit(s) to origin ${branch}.` };
		} catch (error) {
			if (error instanceof SyntaxError) return { ok: false, error: "This push proposal is corrupt; propose the push again." };
			return { ok: false, error: this.clean(error instanceof Error ? error.message : String(error)) };
		} finally {
			await this.git(["update-ref", "-d", `refs/bundles/${id}`]).catch(() => undefined);
			this.discard(id);
		}
	}

	discard(id: string): void {
		if (!/^[0-9a-f-]{36}$/.test(id)) return;
		rmSync(join(this.dir, `${id}.json`), { force: true });
		rmSync(join(this.dir, `${id}.bundle`), { force: true });
	}

	private async inspectBundle(path: string, branch: string): Promise<string | { error: string }> {
		try {
			await this.ensureMirror();
			// bundle commands read the bundle header; verify also needs a repository, so both run in the mirror.
			const out = await this.git(["bundle", "list-heads", path]);
			const checked = checkBundleHeads(out, branch);
			if (!checked.ok) return { error: checked.error };
			await this.git(["bundle", "verify", path]);
			return checked.tip;
		} catch (error) {
			return { error: this.clean(error instanceof Error ? error.message : String(error)) };
		}
	}

	private async ensureMirror(): Promise<void> {
		if (!existsSync(join(this.mirror, "HEAD"))) await this.gitRaw(["init", "--bare", "--quiet", this.mirror]);
		// Point origin at the current remote, so a changed remote takes effect without deleting the mirror.
		// Callers run under the serial lock, so this cannot race another propose/push.
		const want = this.activeRemoteUrl || this.remote();
		const current = await this.git(["remote", "get-url", "origin"]).catch(() => "");
		if (current.trim() === want) return;
		if (current) await this.git(["remote", "set-url", "origin", want]);
		else await this.git(["remote", "add", "origin", want]);
	}

	// Asks origin for a branch tip. Errors (auth, network) propagate: a failed lookup must never look like "no branch yet".
	// Returns undefined only when origin has no such branch; otherwise fetches that commit into the mirror.
	private async fetchRemoteBranch(branch: string): Promise<string | undefined> {
		const listed = await this.git(["ls-remote", "origin", refFor(branch)], true);
		const sha = listed.split(/\s+/)[0] ?? "";
		if (!sha) return undefined;
		if (!/^[0-9a-f]{40,64}$/.test(sha)) throw new Error(`origin returned an unexpected ${branch} reference.`);
		await this.git(["fetch", "--quiet", "origin", `+${refFor(branch)}:refs/remotes/origin/${branch}`], true);
		return sha;
	}

	// For a branch origin does not have yet: the merge-base of its tip and origin main. Undefined when origin has no main
	// or the histories share nothing (then the whole branch is new).
	private async newBranchBase(tip: string): Promise<string | undefined> {
		const mainTip = await this.fetchRemoteBranch("main");
		if (mainTip === undefined) return undefined;
		try {
			const base = (await this.git(["merge-base", tip, mainTip])).trim();
			return /^[0-9a-f]{40,64}$/.test(base) ? base : undefined;
		} catch {
			return undefined;
		}
	}

	private async isAncestor(ancestor: string, tip: string): Promise<boolean> {
		try {
			await this.git(["merge-base", "--is-ancestor", ancestor, tip]);
			return true;
		} catch {
			return false;
		}
	}

	// Runs git inside the mirror. `withToken` adds the GitHub credential for origin only.
	private git(args: string[], withToken = false): Promise<string> {
		return this.gitRaw(["--git-dir", this.mirror, ...args], withToken);
	}

	private gitRaw(args: string[], withToken = false): Promise<string> {
		const token = withToken ? this.readSecret(this.activeSecretName) : undefined;
		if (withToken && !token) return Promise.reject(new Error(noTokenMessage(this.activeSecretName)));
		return new Promise((resolve, reject) => {
			execFile("git", args, { env: this.env(token), maxBuffer: 16 * 1024 * 1024, timeout: 300_000 }, (err, stdout, stderr) => {
				if (err) return reject(new Error(this.clean(String(stderr || err.message))));
				resolve(String(stdout));
			});
		});
	}

	// A small environment: no app secrets (the Anthropic key is in process.env), and no prompts or credential helpers.
	private env(token: string | undefined): NodeJS.ProcessEnv {
		const env: NodeJS.ProcessEnv = {
			PATH: process.env.PATH ?? "/usr/bin:/bin",
			HOME: this.dir,
			GIT_TERMINAL_PROMPT: "0",
			GIT_CONFIG_NOSYSTEM: "1",
			GIT_CONFIG_GLOBAL: "/dev/null",
		};
		// The token goes only to github.com over https (audit H1); tokenGitConfig decides.
		const config = token ? tokenGitConfig(this.activeRemoteUrl || this.remote(), token) : undefined;
		return config ? { ...env, ...config } : env;
	}

	// Removes the token (and its base64 form) from any text that could reach a log or the browser.
	private clean(text: string): string {
		let out = text;
		const tokens = [...new Set([this.readSecret(this.activeSecretName), this.readSecret(GITHUB_TOKEN_SECRET)].filter((t): t is string => !!t))];
		for (const token of tokens) out = out.split(token).join("[token]").split(Buffer.from(`x-access-token:${token}`).toString("base64")).join("[token]");
		return out.trim().slice(0, 500);
	}
}
