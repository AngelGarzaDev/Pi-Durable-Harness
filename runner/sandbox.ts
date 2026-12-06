// Bash sandbox for confined chats. A command from a chat with the orchestrator switch OFF runs inside bubblewrap
// (bwrap), where the only workspace path that exists is that chat's own folder, mounted at its virtual path
// /workspace/<folder>: the same path the file tools and the model's location line use (one name everywhere).
// Nothing is added to the container's volumes: the mounts exist only inside the command's private namespace.
// Pure argv construction here; the process is started by runner/server.ts.
//
// Network (security audit D2): the sandbox always gets its own network namespace (--unshare-net), so it has no route
// to the container networks (app, portal, runner). A chat whose folder has "internet" on gets a filtered egress path
// instead: the runner's proxy (runner/egress.ts) listens on a unix socket, that socket directory is bound into the
// sandbox, and a small bridge inside the sandbox turns 127.0.0.1:3128 into that socket. Unix sockets cross the
// network namespace, so the bind is the only way in, and a chat with internet off never gets the bind.
import type { Scope } from "./confine.js";
import { validScope } from "./confine.js";
import { dirname } from "node:path";
import { EGRESS_PORT } from "./egress.js";

// Where the proxy socket directory appears inside the sandbox. Not under /tmp: the sandbox mounts its own tmpfs there.
export const EGRESS_SANDBOX_DIR = "/run/pdw-egress";
export const EGRESS_SOCKET_NAME = "proxy.sock";

// Host-side egress setup for a sandboxed command with internet on: where the proxy socket is, and the node binary
// used for the in-sandbox bridge (its directory is bound read-only, since /usr/local is not in SYSTEM_RO).
export type EgressSetup = { socketDir: string; node: string };

// System directories the command may read (needed to run a shell and common tools). Read-only.
// /dev is bound from the container, not created: bwrap --dev needs devpts, which the runner container refuses
// (verified 2026-12-05). /proc is not mounted: the runner container refuses a fresh proc mount, and a bind of
// the container's /proc would list the runner's processes. bash and coreutils run without /proc.
const SYSTEM_RO = ["/usr", "/bin", "/sbin", "/lib", "/lib64", "/etc"];

// The bwrap argv that runs `program args...` with the chat's folder as the only visible workspace.
// `root` is the real host workspace directory. Returns undefined for an invalid scope or an orchestrator scope
// (orchestrators are not sandboxed; they keep the workspace-wide behaviour).
export function sandboxArgv(root: string, scope: Scope, program: string, args: string[], bwrap = "bwrap", virtualRoot = "/workspace", egress?: EgressSetup): string[] | undefined {
	if (!validScope(scope) || scope.orchestrator) return undefined;
	return sandboxArgvForDir(`${root}/${scope.folder}`, program, args, bwrap, `${virtualRoot}/${scope.folder}`, scope.internet === true ? egress : undefined);
}

// The bwrap argv for any host directory bound at `mount` (default /workspace) and used as the working directory.
// Production uses it through sandboxArgv; the runner's startup probe uses it too, so the probe runs exactly the flags
// a real command gets (see NOTES 2026-12-05). With `egress` set (internet on), the command runs through the bridge
// described above; without it the command has no network at all.
// `chdir` (default: the mount) is the working directory inside the sandbox; `extraRo` adds read-only paths (MCP servers
// need /usr/local, where the runner image keeps node).
// `--unshare-user-try` (2026-12-05, agent_b, docs/BUG-BASH-SANDBOX.md): ask for a user namespace, but do not fail if
// the host blocks unprivileged user namespaces (e.g. apparmor_restrict_unprivileged_userns). On such a host bwrap
// then falls back to creating the pid/ipc/uts/net namespaces with the container's CAP_SYS_ADMIN (compose.yaml adds
// it for the runner only), instead of refusing before the first namespace is even tried. Where neither userns nor
// CAP_SYS_ADMIN is available the probe in runner/server.ts still fails and confined bash stays refused (fail-closed,
// user decision 2026-12-05: security over a cwd-only fallback).
export function sandboxArgvForDir(folderHost: string, program: string, args: string[], bwrap = "bwrap", mount = "/workspace", egress?: EgressSetup, chdir = mount, extraRo: string[] = []): string[] {
	const argv = [bwrap, "--die-with-parent", "--unshare-user-try", "--unshare-pid", "--unshare-ipc", "--unshare-uts", "--unshare-net", "--new-session", "--dev-bind", "/dev", "/dev", "--tmpfs", "/tmp"];
	for (const dir of [...SYSTEM_RO, ...extraRo]) argv.push("--ro-bind-try", dir, dir);
	argv.push("--bind", folderHost, mount, "--chdir", chdir);
	if (egress) {
		const nodeDir = dirname(egress.node);
		argv.push("--ro-bind", nodeDir, nodeDir, "--ro-bind", egress.socketDir, EGRESS_SANDBOX_DIR);
		const proxy = `http://127.0.0.1:${EGRESS_PORT}`;
		for (const [k, v] of [["HTTP_PROXY", proxy], ["HTTPS_PROXY", proxy], ["http_proxy", proxy], ["https_proxy", proxy], ["NO_PROXY", "localhost,127.0.0.1"]]) argv.push("--setenv", k!, v!);
		argv.push("--", "/bin/sh", "-c", bridgeScript(egress.node), program, ...args);
		return argv;
	}
	argv.push("--", program, ...args);
	return argv;
}

// The shell script that starts the in-sandbox bridge, waits until it accepts connections, then runs the command ($0 and
// $@ are the program and its arguments). The bridge code uses double quotes only, so it can sit inside single quotes.
export function bridgeScript(node: string): string {
	const bridge = `const net=require("net");net.createServer(c=>{const u=net.connect("${EGRESS_SANDBOX_DIR}/${EGRESS_SOCKET_NAME}");c.pipe(u);u.pipe(c);c.on("error",()=>u.destroy());u.on("error",()=>c.destroy());}).listen(${EGRESS_PORT},"127.0.0.1");`;
	const probe = `require("net").connect(${EGRESS_PORT},"127.0.0.1").on("connect",()=>process.exit(0)).on("error",()=>process.exit(1))`;
	return `'${node}' -e '${bridge}' & i=0; until '${node}' -e '${probe}' 2>/dev/null; do i=$((i+1)); [ $i -gt 100 ] && break; sleep 0.05; done; exec "$0" "$@"`;
}

// A hint for the agent when a confined command failed on a path it cannot see. The sandbox shows only the chat's
// folder, so a sibling folder or a parent listing fails with ENOENT/EACCES, which looks like a missing file. The hint
// says what is really going on, so the agent corrects its path instead of guessing. Returns undefined when nothing applies.
export function sandboxHint(output: string, folder: string): string | undefined {
	const where = `/workspace/${folder}`;
	const lines: string[] = [];
	if (/No such file or directory|Permission denied|Operation not permitted/.test(output))
		lines.push(
			`[sandbox] This chat can only see its own folder, ${where} (the folder "${folder}" on the host). ` +
				`Other folders and the rest of the workspace are not visible from bash, so a path such as ../other or /workspace/other ` +
				`reports "No such file" even when the file exists elsewhere. Use paths inside ${where} only.`,
		);
	if (/(^|\s|:)ps: (not found|command not found)|\/proc\b/.test(output))
		lines.push("[sandbox] Process information (ps, /proc) is not available in this sandbox. Use files and commands that do not need it.");
	return lines.length === 0 ? undefined : lines.join("\n");
}
