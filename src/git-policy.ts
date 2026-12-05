// Policy for the approval-gated push (docs/DESIGN.md "Planned: approval-gated git push"). Pure functions, so the rules
// are tested without git or the network. The push service (src/git-push.ts) applies them to real bundles.
export const PUSH_BRANCH = "main";
// Agent branches: agent/<name>-<task>, for review before a merge to main (docs/WORKFLOW.md). The runner has the same rule
// in runner/git-bundle.ts; tests/git-policy.test.ts checks both.
export const AGENT_BRANCH = /^agent\/[a-z0-9]+(-[a-z0-9]+)+$/;
export const MAX_BRANCH_LENGTH = 80;
export function isPushBranch(name: unknown): boolean {
	return typeof name === "string" && name.length <= MAX_BRANCH_LENGTH && (name === PUSH_BRANCH || AGENT_BRANCH.test(name));
}
export const refFor = (branch: string) => `refs/heads/${branch}`;
// git's well-known empty tree: diffing against it lists every file of a first push.
export const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
export const MAX_LISTED_COMMITS = 200;

// Only main and agent/<name>-<task> branches can be pushed. Tags, paths and other names are refused before a bundle is made.
export function checkBranch(branch: unknown): { ok: true } | { ok: false; error: string } {
	if (!isPushBranch(branch)) {
		return { ok: false, error: `Only ${PUSH_BRANCH} or an agent/<name>-<task> branch can be pushed.` };
	}
	return { ok: true };
}

// `git bundle list-heads` prints "<sha> <ref>" lines. A bundle may carry only refs/heads/<branch>: no tags, no other branches.
export function checkBundleHeads(listHeads: string, branch: string = PUSH_BRANCH): { ok: true; tip: string } | { ok: false; error: string } {
	const ref = refFor(branch);
	const heads = listHeads
		.split("\n")
		.map((l) => l.trim())
		.filter((l) => l !== "")
		.map((l) => {
			const [sha, ref] = l.split(" ");
			return { sha: sha ?? "", ref: ref ?? "" };
		})
		.filter((h) => !h.ref.startsWith("HEAD"));
	if (heads.length !== 1 || heads[0].ref !== ref || !/^[0-9a-f]{40,64}$/.test(heads[0].sha)) {
		return { ok: false, error: `The bundle must contain only ${ref}; it contains: ${heads.map((h) => h.ref).join(", ") || "nothing"}.` };
	}
	return { ok: true, tip: heads[0].sha };
}

// A push is allowed only when origin/main is an ancestor of the new tip (no force, no rewritten history).
export function checkFastForward(remoteTip: string | undefined, tip: string, isAncestor: boolean): { ok: true } | { ok: false; error: string } {
	if (remoteTip === undefined) return { ok: true }; // first push of main
	if (!isAncestor) {
		return { ok: false, error: "Not a fast-forward: origin/main has commits this bundle does not contain. Pull them first; force-push is not allowed." };
	}
	return { ok: true };
}

export type NameStatus = { status: string; path: string };

// Parses `git diff --name-status -z`: "M\0path\0", and for renames or copies "R100\0old\0new\0".
export function parseNameStatus(text: string): NameStatus[] {
	const parts = text.split("\0");
	const out: NameStatus[] = [];
	for (let i = 0; i + 1 < parts.length; ) {
		const status = parts[i];
		if (status === "") {
			i++;
			continue;
		}
		if (/^[RC]/.test(status)) {
			out.push({ status, path: `${parts[i + 1]} -> ${parts[i + 2] ?? ""}` });
			i += 3;
		} else {
			out.push({ status, path: parts[i + 1] });
			i += 2;
		}
	}
	return out;
}

export type CommitLine = { sha: string; author: string; subject: string };
// Parses `git log --format=%H%x1f%an%x1f%s%x1e`. Records end with \x1e, fields are separated by \x1f.
export function parseLog(text: string): CommitLine[] {
	return text
		.split("\x1e")
		.map((r) => r.replace(/^\n+/, "").trim())
		.filter((r) => r !== "")
		.map((r) => {
			const [sha, author, ...rest] = r.split("\x1f");
			return { sha, author, subject: rest.join("\x1f") };
		});
}

// Human summary of what a push would send, for the approval card.
export type PushSummary = { branch: string; tip: string; remoteTip: string | undefined; commits: CommitLine[]; commitCount: number; files: NameStatus[] };

// The git settings that send the GitHub token, for one remote. Only https to github.com gets the token: any other host
// (including a remote saved before the pin) gets no credentials at all. Pure, so the rule is tested without git.
export function tokenGitConfig(remote: string, token: string): Record<string, string> | undefined {
	let parsed: URL;
	try {
		parsed = new URL(remote);
	} catch {
		return undefined;
	}
	if (parsed.protocol !== "https:" || parsed.hostname !== GITHUB_HOST || parsed.username || parsed.password) return undefined;
	return {
		GIT_CONFIG_COUNT: "1",
		GIT_CONFIG_KEY_0: `http.${parsed.origin}/.extraheader`,
		GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}`,
	};
}

// The GitHub remote the app pushes to, typed in the browser. Empty clears it. Only https to github.com is accepted: the
// token is sent as an HTTP header to the remote's host, so any other host would receive the GitHub token (audit H1).
export const GITHUB_HOST = "github.com";
export function checkRemoteUrl(url: unknown): { ok: true; url: string } | { ok: false; error: string } {
	if (typeof url !== "string") return { ok: false, error: "The remote must be text." };
	const value = url.trim();
	if (value === "") return { ok: true, url: "" };
	if (value.length > 300 || /\s/.test(value)) return { ok: false, error: "The remote must be one https address with no spaces." };
	let parsed: URL;
	try {
		parsed = new URL(value);
	} catch {
		return { ok: false, error: "The remote must be a full https address, for example https://github.com/owner/repo.git." };
	}
	if (parsed.protocol !== "https:" || !parsed.host || parsed.username || parsed.password) {
		return { ok: false, error: "The remote must be https with no user name or password in the address." };
	}
	if (parsed.hostname !== GITHUB_HOST) return { ok: false, error: `The remote must be on ${GITHUB_HOST}, for example https://github.com/owner/repo.git.` };
	return { ok: true, url: value };
}
