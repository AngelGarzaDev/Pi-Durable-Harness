// Bash sandbox for confined chats. A command from a chat with the orchestrator switch OFF runs inside bubblewrap
// (bwrap), where the only workspace path that exists is that chat's own folder, mounted at /workspace.
// Nothing is added to the container's volumes: the mounts exist only inside the command's private namespace.
// Pure argv construction here; the process is started by runner/server.ts.
import type { Scope } from "./confine.js";
import { validScope } from "./confine.js";

// System directories the command may read (needed to run a shell and common tools). Read-only.
// /dev is bound from the container, not created: bwrap --dev needs devpts, which the runner container refuses
// (verified 2026-12-05). /proc is not mounted: the runner container refuses a fresh proc mount, and a bind of
// the container's /proc would list the runner's processes. bash and coreutils run without /proc.
const SYSTEM_RO = ["/usr", "/bin", "/sbin", "/lib", "/lib64", "/etc"];

// The bwrap argv that runs `program args...` with the chat's folder as the only visible workspace.
// `root` is the real host workspace directory. Returns undefined for an invalid scope or an orchestrator scope
// (orchestrators are not sandboxed; they keep the workspace-wide behaviour).
export function sandboxArgv(root: string, scope: Scope, program: string, args: string[], bwrap = "bwrap"): string[] | undefined {
	if (!validScope(scope) || scope.orchestrator) return undefined;
	return sandboxArgvForDir(`${root}/${scope.folder}`, program, args, bwrap);
}

// The same bwrap argv for any host directory bound as /workspace. Production uses it through sandboxArgv; the runner's
// startup probe uses it too, so the probe runs exactly the flags a real command gets (see NOTES 2026-12-05).
export function sandboxArgvForDir(folderHost: string, program: string, args: string[], bwrap = "bwrap"): string[] {
	const argv = [bwrap, "--die-with-parent", "--unshare-pid", "--unshare-ipc", "--unshare-uts", "--new-session", "--dev-bind", "/dev", "/dev", "--tmpfs", "/tmp"];
	for (const dir of SYSTEM_RO) argv.push("--ro-bind-try", dir, dir);
	argv.push("--bind", folderHost, "/workspace", "--chdir", "/workspace");
	argv.push("--", program, ...args);
	return argv;
}

// A hint for the agent when a confined command failed on a path it cannot see. The sandbox shows only the chat's
// folder, so a sibling folder or a parent listing fails with ENOENT/EACCES, which looks like a missing file. The hint
// says what is really going on, so the agent corrects its path instead of guessing. Returns undefined when nothing applies.
export function sandboxHint(output: string, folder: string): string | undefined {
	const lines: string[] = [];
	if (/No such file or directory|Permission denied|Operation not permitted/.test(output))
		lines.push(
			`[sandbox] This chat can only see its own folder, which is /workspace here (the folder "${folder}" on the host). ` +
				`Other folders and the rest of the workspace are not visible from bash, so a path such as ../other or /workspace/other ` +
				`reports "No such file" even when the file exists elsewhere. Use paths inside /workspace only.`,
		);
	if (/(^|\s|:)ps: (not found|command not found)|\/proc\b/.test(output))
		lines.push("[sandbox] Process information (ps, /proc) is not available in this sandbox. Use files and commands that do not need it.");
	return lines.length === 0 ? undefined : lines.join("\n");
}

// Tool-result text for a confined chat when bwrap is missing. It is read by the model. It names the folder
// restriction first, because that is why the chat cannot see more: /workspace here is only this chat's folder.
export const SANDBOX_UNAVAILABLE_MESSAGE =
	"bash did not run. This chat is confined to its own folder: /workspace is only that folder, not the whole workspace, " +
	"so other folders and the parent directory are not visible here. The runner also cannot start the sandbox (bwrap) that enforces this, " +
	"so the command was refused. Nothing was executed and no files changed. Do not retry bash or try to reach other folders. " +
	"Use the read, write and edit tools on files inside /workspace. " +
	"To run shell commands or see the whole workspace, the user must turn on Orchestrator for this folder (folder settings), " +
	"or ask the operator to enable the sandbox on the runner.";
