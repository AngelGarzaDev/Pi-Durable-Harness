// MCP stdio servers, run inside the runner (no credentials, workspace only). The app asks for start/list/call/stop.
// Each server is a child process started with an explicit, minimal environment: the runner's own environment
// is not passed on, so nothing the runner holds (none, by design) reaches a server.
import { McpClient, StdioTransport, toLlmContent, type LlmContent, type Tool } from "@earendil-works/pi-mcp";
import { lstatSync, realpathSync } from "node:fs";
import { dirname } from "node:path";
import { sandboxArgvForDir, type EgressSetup } from "./sandbox.js";

// `internet` (per server, from mcp.json, default off) lets the server reach the internet on ports 80/443 through the
// runner's filtered proxy. Without it the server runs in the bash sandbox: no network at all (security audit D1).
// `timeoutMs` (per server, default 60 s) is the MCP request/call timeout: servers that analyse large inputs
// (REA) need more than 60 s, so the app passes its per-server value through start and the runner keeps it.
export type McpStartInput = { name: string; command: string; args?: string[]; env?: Record<string, string>; cwd?: string; internet?: boolean; timeoutMs?: number };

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

// What a stdio server needs to run inside bubblewrap. The workspace is bound at `virtualRoot` (the same path the bash
// sandbox uses), and the server's working directory is the matching virtual path.
export type McpSandbox = { bwrap: string; root: string; virtualRoot: string; egress?: EgressSetup };
// Used when the sandbox is unavailable (bwrap missing): the server is refused, never started unconfined.
export const MCP_SANDBOX_UNAVAILABLE = "MCP server cannot start: the sandbox (bwrap) is not available in the runner.";

type Running = { client: McpClient; transport: StdioTransport; tools: Tool[]; timeoutMs: number };
const running = new Map<string, Running>();

const NAME = /^[A-Za-z0-9_-]{1,40}$/;
const MAX_STDERR = 16 * 1024;

// Starts one server and lists its tools. Restarts it if a server with the same name is already running.
// The caller checks that input.cwd (if any) is inside the workspace and passes the host path.
export async function startServer(input: McpStartInput, cwd: string, sandbox?: McpSandbox): Promise<{ tools: Tool[] }> {
	if (!NAME.test(input.name)) throw new Error("bad server name");
	if (typeof input.command !== "string" || !input.command || /[\s;&|`$<>]/.test(input.command)) throw new Error("command must be one program name or path, not a shell string");
	const args = Array.isArray(input.args) ? input.args.map(String) : [];
	const serverCwd = input.cwd ?? cwd;
	await stopServer(input.name);
	const userEnv = Object.fromEntries(Object.entries(input.env ?? {}).map(([k, v]) => [k, String(v)]));
	const env = { PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin", HOME: serverCwd ?? cwd, ...userEnv };
	const transportBase = { inheritEnv: false, stderr: "pipe" as const, maxStderrBytes: MAX_STDERR };
	let transport: StdioTransport;
	if (sandbox) {
		// The wrapped command is bwrap; the server runs inside it with the same environment (bwrap passes it on).
		const sandboxCwd = virtualPath(sandbox, serverCwd);
		const argv = sandboxArgvForDir(sandbox.root, input.command, args, sandbox.bwrap, sandbox.virtualRoot, input.internet === true ? sandbox.egress : undefined, sandboxCwd, [...NODE_RO]);
		const [bwrapBin, ...bwrapArgs] = argv;
		transport = new StdioTransport({ ...transportBase, command: bwrapBin!, args: bwrapArgs, cwd: sandbox.root, env: { ...env, HOME: sandboxCwd } });
	} else {
		transport = new StdioTransport({ ...transportBase, command: input.command, args, cwd: serverCwd, env });
	}
	const timeoutMs = input.timeoutMs && input.timeoutMs > 0 ? input.timeoutMs : 60_000;
	const client = new McpClient({ name: "pi-durable-runner", version: "1.0.0", requestTimeoutMs: timeoutMs });
	await client.connect(transport);
	const tools = await client.listTools();
	running.set(input.name, { client, transport, tools, timeoutMs });
	return { tools };
}

export async function stopServer(name: string): Promise<void> {
	const r = running.get(name);
	if (!r) return;
	running.delete(name);
	await r.client.close().catch(() => {});
}

// Maps a host path inside the workspace to its path inside the sandbox (the workspace root maps to virtualRoot).
function virtualPath(sandbox: McpSandbox, hostPath: string): string {
	if (hostPath === sandbox.root) return sandbox.virtualRoot;
	if (hostPath.startsWith(sandbox.root + "/")) return sandbox.virtualRoot + hostPath.slice(sandbox.root.length);
	return sandbox.virtualRoot;
}

export function listTools(name: string): Tool[] | undefined {
	return running.get(name)?.tools;
}

export async function callTool(name: string, tool: string, args: Record<string, unknown>): Promise<{ content: LlmContent[]; isError: boolean }> {
	const r = running.get(name);
	if (!r) throw new Error("server is not running");
	if (!r.tools.some((t) => t.name === tool)) throw new Error("no such tool on this server");
	const result = await r.client.callTool(tool, args, { timeoutMs: r.timeoutMs });
	return { content: toLlmContent(result), isError: Boolean(result.isError) };
}

export async function stopAll(): Promise<void> {
	await Promise.all([...running.keys()].map(stopServer));
}
