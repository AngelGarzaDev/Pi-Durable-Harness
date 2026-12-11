// Runner side of the approval-gated push: makes a git bundle of main and returns its bytes. No credentials here.
import { execFile } from "node:child_process";
import { lstatSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";

export type BundleResult = { ok: true; bytes: Buffer } | { ok: false; status: number; error: string };

// Same rule as src/git-policy.ts isPushBranch: main, or agent/<name>-<task>. Kept here because the runner builds on its own.
export const PUSH_BRANCH_OK = /^(main|agent\/[a-z0-9]+(-[a-z0-9]+)+)$/;

// True only when <repo>/.git is a real directory inside the repo (BUG-03). A .git *file* (worktree/submodule
// gitdir pointer) or a symlinked .git could point the bundle at a repository outside the chat folder, so it
// is refused; the chat's sandboxed shell can write .git/config, so git is also run with dangerous settings
// neutralised (see bundleGitArgv) rather than trusting the repo's own configuration.
export function repoGitDirOk(repo: string): boolean {
	try {
		const gitPath = join(repo, ".git");
		if (!lstatSync(gitPath).isDirectory()) return false;
		const realRepo = realpathSync(repo);
		const realGit = realpathSync(gitPath);
		return realGit === realRepo || realGit.startsWith(realRepo + sep);
	} catch {
		return false;
	}
}

// The git argv for bundling: config overrides stop a repo's .git/config from running helpers/hooks/fsmonitor
// during the bundle, and the environment is minimal (no inherited config files or prompts).
export function bundleGitArgv(repo: string, file: string, branch: string): string[] {
	return [
		"-C", repo,
		"-c", "core.fsmonitor=", "-c", "core.hooksPath=/dev/null", "-c", "core.sshCommand=", "-c", "core.gitProxy=",
		"-c", "core.pager=cat", "-c", "credential.helper=", "-c", "core.askPass=",
		"bundle", "create", file, `refs/heads/${branch}`,
	];
}

// Runs git in the workspace. The bundle is written under the system temp dir, never inside /workspace.
export async function makeBranchBundle(workspace: string, branch: string): Promise<BundleResult> {
	if (!repoGitDirOk(workspace)) {
		return { ok: false, status: 422, error: `Could not make a bundle: the workspace has no repository or no ${branch} branch.` };
	}
	const dir = mkdtempSync(join(tmpdir(), "pdw-bundle-"));
	const file = join(dir, "branch.bundle");
	try {
		await new Promise<void>((resolve, reject) => {
			execFile("git", bundleGitArgv(workspace, file, branch), {
				maxBuffer: 1024 * 1024, timeout: 120_000,
				env: {
					PATH: process.env.PATH ?? "",
					HOME: dir,
					GIT_CONFIG_NOSYSTEM: "1",
					GIT_CONFIG_GLOBAL: "/dev/null",
					GIT_CONFIG_SYSTEM: "/dev/null",
					GIT_TERMINAL_PROMPT: "0",
					GIT_OPTIONAL_LOCKS: "0",
				},
			}, (err) => err ? reject(err) : resolve());
		});
		return { ok: true, bytes: readFileSync(file) };
	} catch {
		return { ok: false, status: 422, error: `Could not make a bundle: the workspace has no repository or no ${branch} branch.` };
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}
