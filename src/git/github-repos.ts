// GitHub repo <-> secret pairings. One pairing says "use secret <name> for repo <owner/repo>".
// The pairing file holds secret NAMES only — token values stay in the encrypted secret store and
// are never copied here. A missing file means no pairings (the legacy single remote + token pair).
import { join } from "node:path";
import { readJsonObjectFile, writeJsonAtomic } from "../lib/json-file.js";
import { PROVIDER_SECRET_NAMES, SECRET_NAME_RE } from "../secrets/secret-store.js";
import { isCustomProviderSecretName } from "../chats/settings.js";
import { GITHUB_TOKEN_SECRET, noTokenMessage } from "./git-push.js";
import { GithubClient } from "./github-client.js";
import { parseGithubRepo } from "./github-read.js";
import { noGrantMessage } from "../secrets/secret-grants.js";

export type GithubRepos = Record<string, string>;

export type NormalizedRepo = { owner: string; repo: string; key: string; remoteUrl: string };

export type GithubTarget =
	| { ok: true; repo: NormalizedRepo; remoteUrl: string; secretName: string; explicit: boolean }
	| { ok: false; error: string };

export const BAD_REMOTE_MESSAGE = "The Git remote must be a https://github.com/owner/repo address. Set it in Git remote.";

export function githubReposFile(dataDir: string): string {
	return join(dataDir, "github-repos.json");
}

function segmentOk(s: string): boolean {
	return /^[A-Za-z0-9_.-]+$/.test(s) && s !== "." && s !== "..";
}

function build(owner: string, repoRaw: string): NormalizedRepo | undefined {
	const repo = repoRaw.endsWith(".git") ? repoRaw.slice(0, -4) : repoRaw;
	if (!segmentOk(owner) || !segmentOk(repo)) return undefined;
	return {
		owner,
		repo,
		key: `${owner}/${repo}`.toLowerCase(),
		remoteUrl: `https://github.com/${owner}/${repo}.git`,
	};
}

// "owner/repo" shorthand or a strict https://github.com/owner/repo(.git)? address. Anything else
// (other hosts, credentials, extra path segments, queries) is undefined.
export function normalizeRepo(input: unknown): NormalizedRepo | undefined {
	if (typeof input !== "string") return undefined;
	const text = input.trim();
	if (text.length === 0 || text.length > 300) return undefined;
	const fromUrl = parseGithubRepo(text);
	if (fromUrl) return build(fromUrl.owner, fromUrl.repo);
	if (text.includes("://")) return undefined;
	const m = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/.exec(text);
	if (!m) return undefined;
	return build(m[1]!, m[2]!);
}

// A secret name a repo may be paired with: well-formed, and not a provider key (those are granted
// through their own sections, never through a repo pairing or a folder grant).
export function isPairSecretName(name: unknown): name is string {
	return typeof name === "string" && SECRET_NAME_RE.test(name) && !(PROVIDER_SECRET_NAMES as readonly string[]).includes(name) && !isCustomProviderSecretName(name);
}

function validPairings(raw: Record<string, unknown>): GithubRepos {
	const out: GithubRepos = {};
	let dropped = 0;
	for (const key of Object.keys(raw).sort()) {
		const repo = normalizeRepo(key);
		const secret = raw[key];
		if (!repo || !isPairSecretName(secret)) {
			dropped++;
			continue;
		}
		out[repo.key] = secret;
	}
	if (dropped > 0) console.error(`github-repos.json: dropped ${dropped} invalid pairing(s)`);
	return out;
}

// Fail closed on a corrupt file (no pairings -> legacy behavior), but loud: readJsonObjectFile logs
// once and keeps a .bak-corrupt copy, so a later save cannot silently wipe the pairings.
export function loadGithubRepos(dataDir: string): GithubRepos {
	return validPairings(readJsonObjectFile(githubReposFile(dataDir), "github-repos.json"));
}

export function saveGithubRepos(dataDir: string, repos: GithubRepos): void {
	writeJsonAtomic(githubReposFile(dataDir), validPairings(repos as Record<string, unknown>), { mode: 0o600, newline: true, mkdir: true });
}

export function withPairing(repos: GithubRepos, key: string, secretName: string): GithubRepos {
	if (!isPairSecretName(secretName)) return { ...repos };
	const repo = normalizeRepo(key);
	if (!repo) return { ...repos };
	return validPairings({ ...repos, [repo.key]: secretName });
}

export function withoutPairing(repos: GithubRepos, key: string): GithubRepos {
	const repo = normalizeRepo(key);
	if (!repo) return { ...repos };
	const next = { ...repos };
	delete next[repo.key];
	return next;
}

// Sorted {repo, secret} rows for settings/secrets replies. Names only, never values.
export function listPairings(repos: GithubRepos): { repo: string; secret: string }[] {
	return Object.keys(repos)
		.sort()
		.map((repo) => ({ repo, secret: repos[repo]! }));
}

// The secret names a folder may be granted: the legacy token plus every paired secret. Used by the
// grant handler so a paired repo's key can be granted without opening grants to arbitrary secrets.
export function isGrantableSecret(name: string, repos: GithubRepos): boolean {
	return name === GITHUB_TOKEN_SECRET || Object.values(repos).includes(name);
}

export function grantableSecretNames(repos: GithubRepos): string[] {
	return [...new Set([GITHUB_TOKEN_SECRET, ...Object.values(repos)])].sort();
}

// Resolve which repo + secret a GitHub call should use.
// - Explicit repo: a pairing is required; without one this fails closed (never falls back to another
//   repo's key).
// - No repo: the pairing for the default Git remote's repo when one exists, else the legacy pair
//   (GITHUB_TOKEN_SECRET + the configured remote, byte-for-byte the pre-pairing behavior).
export function resolveGithubTarget(input: { requestedRepo?: string; remoteUrl: string; repos: GithubRepos }): GithubTarget {
	if (input.requestedRepo !== undefined) {
		const repo = normalizeRepo(input.requestedRepo);
		if (!repo) return { ok: false, error: `Repo "${input.requestedRepo}" is not an owner/repo name or a https://github.com/owner/repo address.` };
		const secretName = input.repos[repo.key];
		if (!secretName) {
			return {
				ok: false,
				error: `Repo ${repo.key} is not paired with a GitHub key. Ask the user to pair it under Settings > Git repos (save the key under Secrets first, then pair it by name).`,
			};
		}
		return { ok: true, repo, remoteUrl: repo.remoteUrl, secretName, explicit: true };
	}
	const remoteUrl = (input.remoteUrl ?? "").trim();
	const parsed = parseGithubRepo(remoteUrl);
	if (!parsed) return { ok: false, error: BAD_REMOTE_MESSAGE };
	const repo = build(parsed.owner, parsed.repo)!;
	const secretName = input.repos[repo.key];
	if (secretName) return { ok: true, repo, remoteUrl, secretName, explicit: false };
	return { ok: true, repo, remoteUrl, secretName: GITHUB_TOKEN_SECRET, explicit: false };
}

export type GithubAccess = { ok: true; target: Extract<GithubTarget, { ok: true }>; token: string } | { ok: false; error: string };

// One gate for every GitHub tool call: resolve the repo + its paired secret, require the folder's grant for
// THAT secret, then read the token. Fails closed at each step and never names a token's value.
// Legacy order preserved for the no-repo path: when the default remote is unusable and the folder has no
// legacy grant, the grant message wins over the remote message, exactly as before pairings existed.
export function resolveGithubAccess(input: {
	requestedRepo?: unknown;
	remoteUrl: string;
	repos: GithubRepos;
	granted: (secretName: string) => boolean;
	readSecret: (name: string) => string | undefined;
}): GithubAccess {
	if (input.requestedRepo !== undefined && typeof input.requestedRepo !== "string") {
		return { ok: false, error: `Repo "${String(input.requestedRepo)}" is not an owner/repo name or a https://github.com/owner/repo address.` };
	}
	const target = resolveGithubTarget({ requestedRepo: input.requestedRepo as string | undefined, remoteUrl: input.remoteUrl, repos: input.repos });
	if (!target.ok) {
		if (input.requestedRepo === undefined) {
			// Legacy order on the no-repo path was grant -> token -> remote, so a granted folder with no
			// legacy token still hears about the missing token before the unusable remote.
			if (!input.granted(GITHUB_TOKEN_SECRET)) return { ok: false, error: noGrantMessage(GITHUB_TOKEN_SECRET) };
			if (!input.readSecret(GITHUB_TOKEN_SECRET)) return { ok: false, error: noTokenMessage(GITHUB_TOKEN_SECRET) };
		}
		return { ok: false, error: target.error };
	}
	if (!input.granted(target.secretName)) return { ok: false, error: noGrantMessage(target.secretName) };
	const token = input.readSecret(target.secretName);
	if (!token) return { ok: false, error: noTokenMessage(target.secretName) };
	return { ok: true, target, token };
}

export type GithubTestResult = { ok: true; repo: string } | { ok: false; error: string };

// Ephemeral connection test for the Settings pairing form (PLAN GP3, MCP-test pattern): the candidate
// token is used for this one GET and never stored, logged, or echoed — errors are status-only, and a
// caught network message is redacted of the token before it can travel anywhere.
export async function testGithubRepo(input: { repo: unknown; token: unknown; fetchImpl?: typeof fetch }): Promise<GithubTestResult> {
	const normalized = normalizeRepo(input.repo);
	if (!normalized) return { ok: false, error: `Repo "${String(input.repo ?? "")}" is not an owner/repo name or a https://github.com/owner/repo address.` };
	const token = typeof input.token === "string" ? input.token : "";
	if (!token) return { ok: false, error: "Enter a token to test." };
	try {
		const client = new GithubClient({ getToken: () => token, ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}) });
		const res = await client.request(`/repos/${normalized.owner}/${normalized.repo}`);
		if (!res.ok) return { ok: false, error: `GitHub answered ${res.status}. Check the repo and that the token can access it.` };
		return { ok: true, repo: normalized.key };
	} catch (error) {
		const raw = error instanceof Error ? error.message : String(error);
		return { ok: false, error: raw.split(token).join("[redacted]").slice(0, 500) };
	}
}
