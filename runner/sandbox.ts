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
