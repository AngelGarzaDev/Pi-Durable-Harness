// Bash sandbox for every chat (simplification report Phase 2: one execution path). A command from a chat with the
// orchestrator switch OFF runs inside bubblewrap (bwrap), where the only workspace path that exists is that chat's
// own folder, mounted at its virtual path /workspace/<folder>: the same path the file tools and the model's location
// line use (one name everywhere). An orchestrator runs in the same sandbox, but the whole workspace is bound at
// /workspace instead of one folder. Nothing is added to the container's volumes: the mounts exist only inside the
// command's private namespace.
// Pure argv construction here; the process is started by runner/server.ts.
//
// Network (security audit D2; simplification report Phase 1): the sandbox always gets its own network namespace
// (--unshare-net), so it has no route to the container networks (app, runner). The portal service
// was removed in Phase 4; SSH runs in the app itself. A chat whose folder has
// "internet" on gets a filtered egress path instead: the runner relays a unix socket to the egress container
// (runner/egress.ts startEgressRelay), that socket directory is bound into the sandbox, and a small bridge
// inside the sandbox turns 127.0.0.1:3128 into that socket. Unix sockets cross the network namespace, so the
// bind is the only way in, and a chat with internet off never gets the bind. The filtering itself happens in
// the egress container, never in the runner.
import type { Scope } from "./confine.js";
import { validScope } from "./confine.js";
import { dirname } from "node:path";
import { EGRESS_PORT } from "./egress.js";

// Where the proxy socket directory appears inside the sandbox. Not under /tmp: the sandbox mounts its own tmpfs there.
export const EGRESS_SANDBOX_DIR = "/run/pdw-egress";
export const EGRESS_SOCKET_NAME = "proxy.sock";

// Host-side egress setup for a sandboxed command with internet on: where the relay socket is, and the node binary
// used for the in-sandbox bridge (its directory is bound read-only, since /usr/local is not in SYSTEM_RO).
export type EgressSetup = { socketDir: string; node: string };

// System directories the command may read (needed to run a shell and common tools). Read-only.
// /dev is bound from the container, not created: bwrap --dev needs devpts, which the runner container refuses
// (verified 2026-12-05). /proc is not mounted: the runner container refuses a fresh proc mount, and a bind of
// the container's /proc would list the runner's processes. bash and coreutils run without /proc.
const SYSTEM_RO = ["/usr", "/bin", "/sbin", "/lib", "/lib64", "/etc"];

// The bwrap argv that runs `program args...` for a chat scope. Returns undefined only for an invalid scope.
// Confined: the chat's folder is bound at `virtualRoot/<folder>`. Orchestrator: the whole workspace (`root`) is
// bound at `virtualRoot` — same sandbox, wider bind (Phase 2). Internet, when on, goes through the egress relay
// for both scopes; with internet off (or no egress setup) there is no network at all.
export function sandboxArgv(root: string, scope: Scope, program: string, args: string[], bwrap = "bwrap", virtualRoot = "/workspace", egress?: EgressSetup): string[] | undefined {
	if (!validScope(scope)) return undefined;
	const net = scope.internet === true ? egress : undefined;
	if (scope.orchestrator) return sandboxArgvForDir(root, program, args, bwrap, virtualRoot, net);
	return sandboxArgvForDir(`${root}/${scope.folder}`, program, args, bwrap, `${virtualRoot}/${scope.folder}`, net);
}

// The bwrap argv for any host directory bound at `mount` (default /workspace) and used as the working directory.
// Production uses it through sandboxArgv; the runner's startup probe uses it too, so the probe runs exactly the flags
// a real command gets (see NOTES 2026-12-05). With `egress` set (internet on), the command runs through the bridge
// described above; without it the command has no network at all.
// `chdir` (default: the mount) is the working directory inside the sandbox; `extraRo` adds read-only paths (MCP servers
// need /usr/local, where the runner image keeps node).
// `--unshare-user-try` (2026-12-05, agent_b, docs/BUG-BASH-SANDBOX.md): ask for a user namespace, but do not fail if
// the host blocks unprivileged user namespaces (e.g. apparmor_restrict_unprivileged_userns).
// Compose drops all capabilities for the runner (cap_drop: [ALL], no capability added); the syscalls bwrap needs
// (mount/clone/unshare) are granted by the seccomp profile shipped in this repo (deploy/seccomp-runner.json),
// not by any added capability. Where no user namespace can be created the probe in runner/server.ts still fails
// and confined bash stays refused (fail-closed,
// user decision 2026-12-05: security over a cwd-only fallback).
export function sandboxArgvForDir(folderHost: string, program: string, args: string[], bwrap = "bwrap", mount = "/workspace", egress?: EgressSetup, chdir = mount, extraRo: string[] = [], extraBinds: { host: string; mount: string }[] = []): string[] {
	const argv = [bwrap, "--die-with-parent", "--unshare-user-try", "--unshare-pid", "--unshare-ipc", "--unshare-uts", "--unshare-net", "--new-session", "--dev-bind", "/dev", "/dev", "--tmpfs", "/tmp"];
	for (const dir of [...SYSTEM_RO, ...extraRo]) argv.push("--ro-bind-try", dir, dir);
	// Caller-owned writable binds (e.g. a generated config dir mounted over the server's agent dir): host dir first, sandbox path second.
	for (const bind of extraBinds) argv.push("--bind", bind.host, bind.mount);
	argv.push("--bind", folderHost, mount, "--chdir", chdir);
	if (egress) {
		const nodeDir = dirname(egress.node);
		argv.push("--ro-bind", nodeDir, nodeDir, "--ro-bind", egress.socketDir, EGRESS_SANDBOX_DIR);
		const proxy = `http://127.0.0.1:${EGRESS_PORT}`;
		// NODE_USE_ENV_PROXY=1: Node's fetch ignores *_PROXY unless this is set (Node 24+; harmless on older Node). Prefer it over NODE_OPTIONS (PLAN BASH-FETCH).
		for (const [k, v] of [["HTTP_PROXY", proxy], ["HTTPS_PROXY", proxy], ["http_proxy", proxy], ["https_proxy", proxy], ["NODE_USE_ENV_PROXY", "1"], ["NO_PROXY", "localhost,127.0.0.1"]]) argv.push("--setenv", k!, v!);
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
// For an orchestrator (whole workspace bound) only the /proc hint applies: the sandbox mounts no fresh /proc.
export function sandboxHint(output: string, folder: string, orchestrator = false): string | undefined {
	const where = `/workspace/${folder}`;
	const lines: string[] = [];
	if (!orchestrator && /No such file or directory|Permission denied|Operation not permitted/.test(output))
		lines.push(
			`[sandbox] This chat can only see its own folder, ${where} (the folder "${folder}" on the host). ` +
				`Other folders and the rest of the workspace are not visible from bash, so a path such as ../other or /workspace/other ` +
				`reports "No such file" even when the file exists elsewhere. Use paths inside ${where} only.`,
		);
	if (/(^|\s|:)ps: (not found|command not found)|\/proc\b/.test(output))
		lines.push("[sandbox] Process information (ps, /proc) is not available in this sandbox. Use files and commands that do not need it.");
	return lines.length === 0 ? undefined : lines.join("\n");
}
