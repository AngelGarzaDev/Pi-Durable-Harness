// GitHub repo <-> secret pairings (PLAN GP1): normalization, fail-closed load, resolver fallbacks.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	githubReposFile,
	grantableSecretNames,
	isGrantableSecret,
	isPairSecretName,
	listPairings,
	loadGithubRepos,
	normalizeRepo,
	resolveGithubTarget,
	saveGithubRepos,
	withPairing,
	withoutPairing,
} from "../src/git/github-repos.ts";

test("normalizeRepo accepts shorthand and https URLs, lowercases the key", () => {
	assert.deepEqual(normalizeRepo("AngelGarzaDev/Pi-Durable-Harness"), {
		owner: "AngelGarzaDev",
		repo: "Pi-Durable-Harness",
		key: "angelgarzadev/pi-durable-harness",
		remoteUrl: "https://github.com/AngelGarzaDev/Pi-Durable-Harness.git",
	});
	assert.equal(normalizeRepo("https://github.com/Owner/Repo.git")?.key, "owner/repo");
	assert.equal(normalizeRepo("https://github.com/Owner/Repo/")?.key, "owner/repo");
	assert.equal(normalizeRepo(" Owner/Repo.git ")?.key, "owner/repo");
});

test("normalizeRepo rejects everything else", () => {
	for (const bad of [
		"",
		"repo",
		"a/b/c",
		"https://gitlab.com/o/r",
		"https://github.com/o/r/issues",
		"https://github.com/o/r?x=1",
		"https://user@github.com/o/r",
		"http://github.com/o/r",
		"../etc",
		"o/..",
		"o/",
		"/r",
		"ow ner/repo",
		42,
		undefined,
	]) {
		assert.equal(normalizeRepo(bad), undefined, JSON.stringify(bad));
	}
});

test("isPairSecretName refuses provider keys and malformed names", () => {
	assert.equal(isPairSecretName("github_token_harness"), true);
	assert.equal(isPairSecretName("github_repo_token"), true);
	assert.equal(isPairSecretName("anthropic_api_key"), false);
	assert.equal(isPairSecretName("openai_api_key"), false);
	assert.equal(isPairSecretName("meta_api_key"), false);
	assert.equal(isPairSecretName("Bad-Name"), false);
	assert.equal(isPairSecretName("a"), false);
	assert.equal(isPairSecretName(42), false);
});

test("save/load round-trip is mode 600 and sorted; with/without pairing are pure", () => {
	const dir = mkdtempSync(join(tmpdir(), "pdw-repos-"));
	assert.deepEqual(loadGithubRepos(dir), {});
	const one = withPairing({}, "Owner/Repo", "github_token_repo");
	assert.deepEqual(one, { "owner/repo": "github_token_repo" });
	saveGithubRepos(dir, withPairing(one, "https://github.com/Other/Thing.git", "github_token_thing"));
	assert.deepEqual(loadGithubRepos(dir), { "other/thing": "github_token_thing", "owner/repo": "github_token_repo" });
	assert.equal(statSync(githubReposFile(dir)).mode & 0o777, 0o600);
	assert.deepEqual(listPairings(loadGithubRepos(dir)), [
		{ repo: "other/thing", secret: "github_token_thing" },
		{ repo: "owner/repo", secret: "github_token_repo" },
	]);
	assert.deepEqual(withoutPairing(one, "owner/repo"), {});
	assert.deepEqual(one, { "owner/repo": "github_token_repo" }, "inputs are not mutated");
	assert.deepEqual(withPairing(one, "bad", "github_token_x"), one, "invalid repo is a no-op");
	assert.deepEqual(withPairing(one, "o/r", "anthropic_api_key"), one, "provider secret is refused");
});

test("a corrupt or partly invalid pairings file fails closed (valid entries survive, invalid dropped)", () => {
	const dir = mkdtempSync(join(tmpdir(), "pdw-repos-"));
	writeFileSync(githubReposFile(dir), "{ not json");
	assert.deepEqual(loadGithubRepos(dir), {});
	writeFileSync(
		githubReposFile(dir),
		JSON.stringify({ "Owner/Repo": "github_token_repo", "not a repo": "github_token_x", "a/b": "anthropic_api_key", "c/d": 7 }),
	);
	assert.deepEqual(loadGithubRepos(dir), { "owner/repo": "github_token_repo" });
});

test("resolver: no repo + no pairing is the legacy pair, byte-for-byte", () => {
	const r = resolveGithubTarget({ remoteUrl: "https://github.com/Owner/Repo.git", repos: {} });
	assert.equal(r.ok, true);
	if (r.ok) {
		assert.equal(r.secretName, "github_repo_token");
		assert.equal(r.remoteUrl, "https://github.com/Owner/Repo.git");
		assert.equal(r.explicit, false);
		assert.equal(r.repo.key, "owner/repo");
	}
});

test("resolver: no repo uses the default remote's pairing when present", () => {
	const r = resolveGithubTarget({ remoteUrl: "https://github.com/Owner/Repo", repos: { "owner/repo": "github_token_repo" } });
	assert.equal(r.ok, true);
	if (r.ok) assert.equal(r.secretName, "github_token_repo");
});

test("resolver: explicit paired repo resolves its own key and canonical remote", () => {
	const r = resolveGithubTarget({ requestedRepo: "Other/Thing", remoteUrl: "https://github.com/Owner/Repo.git", repos: { "other/thing": "github_token_thing" } });
	assert.equal(r.ok, true);
	if (r.ok) {
		assert.equal(r.secretName, "github_token_thing");
		assert.equal(r.remoteUrl, "https://github.com/Other/Thing.git");
		assert.equal(r.explicit, true);
	}
});

test("resolver: explicit unpaired or malformed repo fails closed", () => {
	const unpaired = resolveGithubTarget({ requestedRepo: "someone/else", remoteUrl: "https://github.com/Owner/Repo.git", repos: {} });
	assert.equal(unpaired.ok, false);
	if (!unpaired.ok) assert.match(unpaired.error, /not paired with a GitHub key/);
	const bad = resolveGithubTarget({ requestedRepo: "https://gitlab.com/o/r", remoteUrl: "https://github.com/Owner/Repo.git", repos: {} });
	assert.equal(bad.ok, false);
	const noRemote = resolveGithubTarget({ remoteUrl: "not a url", repos: {} });
	assert.equal(noRemote.ok, false);
	if (!noRemote.ok) assert.equal(noRemote.error, "The Git remote must be a https://github.com/owner/repo address. Set it in Git remote.");
});

test("grantable secrets are the legacy token plus paired names only", () => {
	const repos = { "owner/repo": "github_token_repo" };
	assert.equal(isGrantableSecret("github_repo_token", repos), true);
	assert.equal(isGrantableSecret("github_token_repo", repos), true);
	assert.equal(isGrantableSecret("some_other_secret", repos), false);
	assert.deepEqual(grantableSecretNames(repos), ["github_repo_token", "github_token_repo"]);
});
