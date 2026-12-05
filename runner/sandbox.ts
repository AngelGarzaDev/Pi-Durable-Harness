// Bash sandbox for confined chats. A command from a chat with the orchestrator switch OFF runs inside bubblewrap
// (bwrap), where the only workspace path that exists is that chat's own folder, mounted at /workspace.
// Nothing is added to the container's volumes: the mounts exist only inside the command's private namespace.
// Pure argv construction here; the process is started by runner/server.ts.
import type { Scope } from "./confine.js";
import { validScope } from "./confine.js";

// System directories the command may read (needed to run a shell and common tools). Read-only.
const SYSTEM_RO = ["/usr", "/bin", "/sbin", "/lib", "/lib64", "/etc"];

// The bwrap argv that runs `program args...` with the chat's folder as the only visible workspace.
// `root` is the real host workspace directory. Returns undefined for an invalid scope or an orchestrator scope
// (orchestrators are not sandboxed; they keep the workspace-wide behaviour).
export function sandboxArgv(root: string, scope: Scope, program: string, args: string[], bwrap = "bwrap"): string[] | undefined {
	if (!validScope(scope) || scope.orchestrator) return undefined;
	const folderHost = `${root}/${scope.folder}`;
	const argv = [bwrap, "--die-with-parent", "--unshare-pid", "--unshare-ipc", "--unshare-uts", "--new-session", "--proc", "/proc", "--dev", "/dev", "--tmpfs", "/tmp"];
	for (const dir of SYSTEM_RO) argv.push("--ro-bind-try", dir, dir);
	argv.push("--bind", folderHost, "/workspace", "--chdir", "/workspace");
	argv.push("--", program, ...args);
	return argv;
}
