// MCP stdio servers, run inside the runner (no credentials, workspace only). The app asks for start/list/call/stop.
// Each server is a child process started with an explicit, minimal environment: the runner's own environment
// is not passed on, so nothing the runner holds (none, by design) reaches a server.
//
// Phase 2 (one execution path): one instance per (server, scope-bind). The bind is what the sandbox mounts —
// the chat's folder at /workspace/<folder> for a confined chat, or the whole workspace at /workspace for an
// orchestrator (or a scopeless request, the app's global servers). A folder chat's MCP server therefore cannot
// read a sibling folder: the bind simply does not contain it. Instances stop after an idle period
// (MCP_IDLE_STOP_MS) and when a call times out, so a chat that goes away does not leave servers running.
import { McpClient, StdioTransport, toLlmContent, type LlmContent, type Tool } from "@earendil-works/pi-mcp";
import { lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative } from "node:path";
import { sandboxArgvForDir, type EgressSetup } from "./sandbox.js";

// `internet` (per server, from mcp.json, default off) lets the server reach the internet on ports 80/443 through the
// runner's filtered proxy (the egress container relay). It also needs the scope to allow internet (see McpSandbox):
// a scoped request with internet off gives the server no network whatever its own flag says. Without internet
// the server runs in the sandbox with no network at all (security audit D1).
// `timeoutMs` (per server, default 60 s) is the MCP request/call timeout: servers that analyse large inputs
// (REA) need more than 60 s, so the app passes its per-server value through start and the runner keeps it.
export type McpStartInput = { name: string; command: string; args?: string[]; env?: Record<string, string>; cwd?: string; internet?: boolean; timeoutMs?: number; files?: Record<string, string> };

// Read-only paths a server's program may need: /usr/local (the runner image's node) and the install root of the node
// running the runner, which is the same directory in the image and elsewhere under ~/.local or nvm.
// bwrap cannot mount on a symlink (on some hosts /usr/local is one), so only real directories are kept.
const NODE_RO = [...new Set(["/usr/local", dirname(dirname(realpathSync(process.execPath)))])].filter((d) => d !== "/" && d !== "/home" && isRealDir(d));
function isRealDir(path: string): boolean {
	try {
		return lstatSync(path).isDirectory();
	} catch {
		return false;
	}
}

// The runner built-in command the app sends for pi-web-access (src/web-search.ts). Resolved to the installed
// package inside the runner, never to a path in the app container (which the sandbox could not see anyway).
export const WEB_ACCESS_COMMAND = "pi-web-access";

// What a stdio server needs to run inside bubblewrap. `root`/`virtualRoot` name the whole workspace (the launch
// directory of the bwrap process); `bindDir`/`mount` name what is actually bound inside the sandbox — by default
// the whole workspace at virtualRoot, overridden per scope by runner/server.ts: a confined chat's folder bound
// at its virtual path. `internet`, when set, is the scope's internet switch.
export type McpSandbox = { bwrap: string; root: string; virtualRoot: string; egress?: EgressSetup; bindDir?: string; mount?: string; internet?: boolean };
// Used when the sandbox is unavailable (bwrap missing): the server is refused, never started unconfined.
export const MCP_SANDBOX_UNAVAILABLE = "MCP server cannot start: the sandbox (bwrap) is not available in the runner.";
// An instance with no start/call/list for this long is stopped (Phase 2 idle stop).
export const MCP_IDLE_STOP_MS = 120_000;

type Running = { client: McpClient; transport: StdioTransport; tools: Tool[]; timeoutMs: number; bindKey: string; timer?: NodeJS.Timeout; filesDir?: string };
const running = new Map<string, Running>();

const NAME = /^[A-Za-z0-9_-]{1,40}$/;
const MAX_STDERR = 16 * 1024;

// The instance key for a (server, scope-bind) pair. `bindKey` is `<host bind dir>@<mount inside the sandbox>`.
function instanceKey(name: string, bindKey: string): string {
	return `${name}\n${bindKey}`;
}
function bindKeyOf(sandbox: McpSandbox | undefined, serverCwd: string): string {
	if (!sandbox) return `host:${serverCwd}`;
	return `${sandbox.bindDir ?? sandbox.root}@${sandbox.mount ?? sandbox.virtualRoot}`;
}

// Resolves the instance a name (and optional bind) refers to: the exact bind when given, otherwise the most
// recently started instance with that name (the app's global servers run scopeless, so there is one).
function resolveKey(name: string, bindKey?: string): string | undefined {
	if (bindKey !== undefined) {
		const key = instanceKey(name, bindKey);
		return running.has(key) ? key : undefined;
	}
	let found: string | undefined;
	for (const key of running.keys()) if (key.startsWith(`${name}\n`)) found = key;
	return found;
}

function touch(key: string): void {
	const r = running.get(key);
	if (!r) return;
	if (r.timer) clearTimeout(r.timer);
	r.timer = setTimeout(() => void stopInstance(key), MCP_IDLE_STOP_MS);
	r.timer.unref?.();
}

// The node_modules directory holding a resolved script path (for the read-only bind the sandbox needs).
function nodeModulesDirOf(scriptPath: string): string {
	const marker = "/node_modules/";
	const i = scriptPath.indexOf(marker);
	return i >= 0 ? scriptPath.slice(0, i + marker.length - 1) : dirname(scriptPath);
}

// Starts one server (in the given scope bind) and lists its tools. Restarts the instance for the same
// (server, bind) if one is already running; other binds' instances are left alone.
// The caller checks that input.cwd (if any) is inside the workspace and passes the host path.
export async function startServer(input: McpStartInput, cwd: string, sandbox?: McpSandbox): Promise<{ tools: Tool[]; bindKey: string }> {
	if (!NAME.test(input.name)) throw new Error("bad server name");
	if (typeof input.command !== "string" || !input.command || /[\s;&|`$<>]/.test(input.command)) throw new Error("command must be one program name or path, not a shell string");
	let args = Array.isArray(input.args) ? input.args.map(String) : [];
	let command = input.command;
	const extraRo: string[] = [];
	// pi-web-access is a runner built-in (Phase 2): resolve it from the runner's own installed packages and run
	// it with the runner's node. Its node_modules is bound read-only into the sandbox (NODE_RO pattern).
	const isWebAccess = command === WEB_ACCESS_COMMAND;
	if (isWebAccess) {
		let script: string;
		try {
			script = createRequire(import.meta.url).resolve("pi-web-access/dist/mcp-cli.js");
		} catch {
			throw new Error("pi-web-access is not installed in the runner");
		}
		command = process.execPath;
		args = [script, ...args];
		extraRo.push(nodeModulesDirOf(script));
	}
	const serverCwd = input.cwd ?? cwd;
	const bindKey = bindKeyOf(sandbox, serverCwd);
	const key = instanceKey(input.name, bindKey);
	await stopInstance(key);
	const userEnv = Object.fromEntries(Object.entries(input.env ?? {}).map(([k, v]) => [k, String(v)]));
	const env = { PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin", HOME: serverCwd ?? cwd, ...userEnv };
	// Caller-supplied files (e.g. a generated web-search.json): in the sandbox they are bind-mounted writable
	// over the server's agent dir from a fresh tmpdir (removed on stop); otherwise written straight into it.
	const agentDir = typeof userEnv.PI_CODING_AGENT_DIR === "string" && userEnv.PI_CODING_AGENT_DIR.startsWith("/") ? userEnv.PI_CODING_AGENT_DIR : serverCwd;
	const fileEntries: [string, string][] = [];
	const extraBinds: { host: string; mount: string }[] = [];
	let filesDir: string | undefined;
	if (input.files) {
		for (const [rel, content] of Object.entries(input.files)) {
			const parts = rel.split("/");
			if (!rel || rel.startsWith("/") || parts.some((p) => !p || p === "." || p === "..")) throw new Error(`bad mcp file path: ${rel}`);
			fileEntries.push([rel, String(content)]);
		}
		if (fileEntries.length > 0 && sandbox) {
			filesDir = mkdtempSync(join(tmpdir(), "pdw-mcp-files-"));
			try {
				for (const [rel, content] of fileEntries) {
					const dest = join(filesDir, rel);
					mkdirSync(dirname(dest), { recursive: true });
					writeFileSync(dest, content, { mode: 0o600 });
				}
			} catch (error) {
				rmSync(filesDir, { recursive: true, force: true });
				filesDir = undefined;
				throw error;
			}
			extraBinds.push({ host: filesDir, mount: agentDir });
		}
	}
	let client: McpClient | undefined;
	try {
	const transportBase = { inheritEnv: false, stderr: "pipe" as const, maxStderrBytes: MAX_STDERR };
	let transport: StdioTransport;
	if (sandbox) {
		// The wrapped command is bwrap; the server runs inside it with the same environment (bwrap passes it on).
		// Only the scope bind exists inside: a confined folder, or the whole workspace for an orchestrator.
		const hostBind = sandbox.bindDir ?? sandbox.root;
		const mount = sandbox.mount ?? sandbox.virtualRoot;
		const sandboxCwd = virtualPath(hostBind, mount, serverCwd);
		// Internet needs both the server's own flag (or the web built-in, internet by design) and the scope's
		// switch when the request carried a scope. sandboxArgvForDir then sets the proxy variables; otherwise none.
		const wantNet = input.internet === true || isWebAccess;
		const egress = wantNet && sandbox.internet !== false ? sandbox.egress : undefined;
		const argv = sandboxArgvForDir(hostBind, command, args, sandbox.bwrap, mount, egress, sandboxCwd, [...NODE_RO, ...extraRo], extraBinds);
		const [bwrapBin, ...bwrapArgs] = argv;
		transport = new StdioTransport({ ...transportBase, command: bwrapBin!, args: bwrapArgs, cwd: sandbox.root, env: { ...env, HOME: sandboxCwd } });
	} else {
		if (fileEntries.length > 0) {
			let ancestor = agentDir;
			while (!lstatSync(ancestor, { throwIfNoEntry: false })) ancestor = dirname(ancestor);
			const realAgentDir = join(realpathSync(ancestor), relative(ancestor, agentDir));
			mkdirSync(realAgentDir, { recursive: true });
			for (const [rel, content] of fileEntries) {
				const destDir = join(realAgentDir, dirname(rel));
				let destAncestor = destDir;
				while (!lstatSync(destAncestor, { throwIfNoEntry: false })) destAncestor = dirname(destAncestor);
				const containedDestDir = join(realpathSync(destAncestor), relative(destAncestor, destDir));
				if (containedDestDir !== realAgentDir && !containedDestDir.startsWith(realAgentDir + "/")) throw new Error(`bad mcp file path: ${rel}`);
				mkdirSync(containedDestDir, { recursive: true });
				const realDestDir = realpathSync(containedDestDir);
				if (realDestDir !== realAgentDir && !realDestDir.startsWith(realAgentDir + "/")) throw new Error(`bad mcp file path: ${rel}`);
				const dest = join(realDestDir, basename(rel));
				if (lstatSync(dest, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error(`bad mcp file path: ${rel}`);
				writeFileSync(dest, content, { mode: 0o600 });
			}
		}
		transport = new StdioTransport({ ...transportBase, command, args, cwd: serverCwd, env });
	}
	const timeoutMs = input.timeoutMs && input.timeoutMs > 0 ? input.timeoutMs : 60_000;
	client = new McpClient({ name: "pi-durable-runner", version: "1.0.0", requestTimeoutMs: timeoutMs });
	await client.connect(transport);
	const tools = await client.listTools();
	running.set(key, { client, transport, tools, timeoutMs, bindKey, ...(filesDir ? { filesDir } : {}) });
	touch(key);
	return { tools, bindKey };
	} catch (error) {
		await client?.close().catch(() => {});
		if (filesDir) rmSync(filesDir, { recursive: true, force: true });
		throw error;
	}
}

async function stopInstance(key: string): Promise<void> {
	const r = running.get(key);
	if (!r) return;
	running.delete(key);
	if (r.timer) clearTimeout(r.timer);
	await r.client.close().catch(() => {});
	if (r.filesDir) rmSync(r.filesDir, { recursive: true, force: true });
}

// Stops an instance. With a bindKey, only that (server, bind) instance; without, every instance of the server
// (the app stops its global servers by name).
export async function stopServer(name: string, bindKey?: string): Promise<void> {
	if (bindKey !== undefined) {
		await stopInstance(instanceKey(name, bindKey));
		return;
	}
	await Promise.all([...running.keys()].filter((k) => k.startsWith(`${name}\n`)).map(stopInstance));
}

// Maps a host path to its path inside the sandbox bind (the bind root maps to the mount; anything outside the
// bind falls back to the mount — the caller has already checked the cwd is inside the scope).
function virtualPath(hostBind: string, mount: string, hostPath: string): string {
	if (hostPath === hostBind) return mount;
	if (hostPath.startsWith(hostBind + "/")) return mount + hostPath.slice(hostBind.length);
	return mount;
}

export function listTools(name: string, bindKey?: string): Tool[] | undefined {
	const key = resolveKey(name, bindKey);
	if (!key) return undefined;
	touch(key);
	return running.get(key)?.tools;
}

export async function callTool(name: string, tool: string, args: Record<string, unknown>, bindKey?: string): Promise<{ content: LlmContent[]; isError: boolean }> {
	const key = resolveKey(name, bindKey);
	if (!key) throw new Error("server is not running");
	const r = running.get(key)!;
	if (!r.tools.some((t) => t.name === tool)) throw new Error("no such tool on this server");
	try {
		const result = await r.client.callTool(tool, args, { timeoutMs: r.timeoutMs });
		touch(key);
		return { content: toLlmContent(result), isError: Boolean(result.isError) };
	} catch (error) {
		// A timed-out (or otherwise failed) call leaves the instance in an unknown state: stop it, so the next
		// call starts a fresh one instead of talking to a wedged server.
		if (/time.?out|timed out/i.test(error instanceof Error ? error.message : String(error))) await stopInstance(key);
		throw error;
	}
}

export async function stopAll(): Promise<void> {
	await Promise.all([...running.keys()].map(stopInstance));
}
