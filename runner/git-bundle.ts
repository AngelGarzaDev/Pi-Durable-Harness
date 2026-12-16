// Runner side of the approval-gated push: makes a git bundle of a branch and returns its bytes. No credentials here.
// Phase 2: the bundle runs inside the chat's bubblewrap sandbox (through the argv builder the caller supplies,
// built with runner/sandbox.ts sandboxArgv) and the bundle bytes come back on standard output
// (`git bundle create - refs/heads/<branch>`), so no temp file inside or outside the sandbox is needed and a
// chat-controlled .git cannot make the runner process itself run helpers. The BUG-03 hardening stays as a second
// layer: only a repo whose .git is a real directory inside the repo is bundled, and the config overrides below
// neutralise hooks/fsmonitor/helpers even inside the sandbox.
import { execFile } from "node:child_process";
import { lstatSync, realpathSync } from "node:fs";
import { join, sep } from "node:path";

export type BundleResult = { ok: true; bytes: Buffer } | { ok: false; status: number; error: string };

// Same rule as src/git-policy.ts isPushBranch: main, or agent/<name>-<task>. Defined once in
// shared/git-branch.ts; re-exported here under the name runner/server.ts uses. NOTE: the shared rule
// carries the app's 80-character cap, which the previous runner-local copy lacked — the runner now
// refuses >80-char agent branches too (behaviour tightening, see shared/git-branch.ts).
import { PUSH_BRANCH_OK } from "../shared/git-branch.js";
import { normalizeRepoDirectory } from "../shared/confine.js";
export { PUSH_BRANCH_OK };

// The bundle is captured on stdout, so cap it: a bundle bigger than this is refused instead of held in memory.
export const BUNDLE_MAX_BYTES = 256 * 1024 * 1024;

// True only when <repo>/.git is a real directory inside the repo (BUG-03). A .git *file* (worktree/submodule
// gitdir pointer) or a symlinked .git could point the bundle at a repository outside the chat folder, so it
// is refused; the chat's sandboxed shell can write .git/config, so git is also run with dangerous settings
// neutralised (see bundleGitArgv) rather than trusting the repo's own configuration. `repo` is a HOST path.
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

// repoDirOk(mount, directory): the repo at <mount>/<directory> ("" = mount itself) is bundleable — the
// directory is re-normalized with the shared rule, its realpath must stay inside the mount (a symlink
// component is allowed only when it resolves inside; symlink-out is refused), and the target must then
// pass repoGitDirOk. `mount` and the result are HOST paths (inside the sandbox, the mount IS the path).
export function repoDirOk(mount: string, directory: unknown): boolean {
	const dir = normalizeRepoDirectory(directory);
	if (dir === undefined) return false;
	try {
		const target = dir ? join(mount, ...dir.split("/")) : mount;
		const realMount = realpathSync(mount);
		const realTarget = realpathSync(target);
		if (realTarget !== realMount && !realTarget.startsWith(realMount + sep)) return false;
		return repoGitDirOk(target);
	} catch {
		return false;
	}
}

// The git argv for bundling: config overrides stop a repo's .git/config from running helpers/hooks/fsmonitor
// during the bundle. With file "-" the bundle is written to standard output (Phase 2 sandboxed path); the caller
// decides which repo path (inside the sandbox) and file to pass.
export function bundleGitArgv(repo: string, file: string, branch: string): string[] {
	return [
		"-C", repo,
		"-c", "core.fsmonitor=", "-c", "core.hooksPath=/dev/null", "-c", "core.sshCommand=", "-c", "core.gitProxy=",
		"-c", "core.pager=cat", "-c", "credential.helper=", "-c", "core.askPass=",
		"bundle", "create", file, `refs/heads/${branch}`,
	];
}

// Builds the full argv (bwrap ...) for a program+args pair in the chat's sandbox. The caller (runner/server.ts)
// supplies it from sandboxArgv with the chat scope, so the bundle runs with exactly a bash command's confinement:
// the repo folder bound (or the whole workspace for a root repo), no network, system dirs read-only.
export type BundleSandbox = { argvFor: (program: string, args: string[]) => string[] };

// Runs git inside the sandbox and returns the bundle bytes from stdout. `repoInside` is the repo path INSIDE the
// sandbox (the virtual path sandboxArgv binds); `hostRepo`, when given, is re-checked with repoGitDirOk
// (BUG-03) before anything runs. The environment is minimal: no inherited config files or prompts, HOME in the
// sandbox's tmpfs /tmp.
export async function makeBranchBundle(repoInside: string, branch: string, sandbox: BundleSandbox, hostRepo?: string): Promise<BundleResult> {
	if (hostRepo !== undefined && !repoGitDirOk(hostRepo)) {
		return { ok: false, status: 422, error: `Could not make a bundle: the workspace has no repository or no ${branch} branch.` };
	}
	const argv = sandbox.argvFor("git", bundleGitArgv(repoInside, "-", branch));
	const [bin, ...rest] = argv;
	if (!bin) return { ok: false, status: 422, error: `Could not make a bundle: the workspace has no repository or no ${branch} branch.` };
	try {
		const stdout = await new Promise<Buffer>((resolve, reject) => {
			execFile(bin, rest, {
				maxBuffer: BUNDLE_MAX_BYTES, timeout: 120_000, encoding: "buffer",
				env: {
					PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
					HOME: "/tmp",
					GIT_CONFIG_NOSYSTEM: "1",
					GIT_CONFIG_GLOBAL: "/dev/null",
					GIT_CONFIG_SYSTEM: "/dev/null",
					GIT_TERMINAL_PROMPT: "0",
					GIT_OPTIONAL_LOCKS: "0",
				},
			}, (err, out) => err ? reject(err) : resolve(out as unknown as Buffer));
		});
		if (stdout.length === 0) throw new Error("empty bundle");
		return { ok: true, bytes: stdout };
	} catch {
		return { ok: false, status: 422, error: `Could not make a bundle: the workspace has no repository or no ${branch} branch.` };
	}
}
