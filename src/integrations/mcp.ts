// MCP servers for the chat. Stdio servers run in the runner (POST /v1/mcp/*); http servers are reached from here.
// Each server becomes one pi-durable extension named mcp:<server>, with tools named mcp__<server>__<tool>.
// Exposure: "direct" (default) offers the tools to the model; "hidden" keeps them callable by programs only;
// "deferred" offers them only after the model loads them with tool_search (see src/agent/harness.ts).
import { randomUUID } from "node:crypto";
import { McpClient, StdioTransport, StreamableHttpTransport, toLlmContent, type McpServerConfig, type Tool } from "@earendil-works/pi-mcp";
import { defineExtension, defineTool, type Registry } from "@earendil-works/pi-durable";
import { unsafe } from "@earendil-works/pi-schema";
import { checkServer, readMcpConfig, addServer, removeServer, type McpEntry } from "./mcp-config.js";
import type { SshExecOptions, SshExecResult } from "../secrets/ssh-exec.js";
import { RunnerClient } from "../lib/runner-client.js";

export type ServerState = "connecting" | "ready" | "error" | "stopped";
// Built-in servers are configured in code, not mcp.json. Their names are reserved.
// A builtin with runner:true runs as a stdio server in the runner (like mcp.json stdio entries), not in
// this process: it needs the workspace volume / sandbox and must not run untrusted code next to the API key.
// allowedTools, when set, filters the tools the server advertises down to that allowlist.
// timeoutMs, when set, is the per-call timeout for this server (default 60 s).
// internet, when true, lets a runner builtin reach the internet through the runner's filtered egress (Gradle downloads).
export type BuiltinServer = { name: string; command: string; args: string[]; env: Record<string, string>; description?: string; runner?: boolean; allowedTools?: ReadonlySet<string>; timeoutMs?: number; internet?: boolean; spawnNow?: () => { env?: Record<string, string>; files?: Record<string, string> } | Promise<{ env?: Record<string, string>; files?: Record<string, string> } | undefined> };
// The "portal" name (remote machines over SSH) is reserved even though there is no portal server entry:
// SSH runs in this process (src/secrets/ssh-exec.ts) via the PortalStore's PortalAccess, and its tools are used
// through the per-host ssh-<host> servers. mcp.json cannot use "portal" or any ssh-<host> name.
export const PORTAL_SERVER = "portal";
// listHostNames() lists the host names the local store knows. Each one becomes its own server, ssh-<host>, so
// it can be switched on or off. runExec runs one command on a named host over SSH.
export interface PortalAccess {
	listHostNames(): Promise<string[]>;
	runExec(name: string, command: string, timeoutMs?: number, options?: SshExecOptions): Promise<SshExecResult>;
}
export type PortalConfig = PortalAccess;
export const SSH_PREFIX = "ssh-";
// The remote_exec schema without the host argument: the host is fixed per ssh-<host> server.
function sshSchema(input: unknown): Record<string, unknown> {
	const schema = structuredClone((input ?? { type: "object", properties: {} }) as Record<string, any>);
	if (schema.properties) delete schema.properties.host;
	if (Array.isArray(schema.required)) schema.required = schema.required.filter((r: string) => r !== "host");
	return schema;
}
// Model tool names are limited to 64 characters: mcp__<server>__<tool>.
const MAX_TOOL_NAME = 64;
// The codemode namespace for one server's tools (Phase 2): a sanitized server name, so it is a valid
// script identifier (`api("<name>")` shows the tools, and scripts call them as tools.mcp__<name>__<tool>).
// Verified against ToolNamespace/Extension.namespace in pi-durable's harness types. The description is the
// server's configured description where one is available at the site, else a plain `MCP server <name>`.
function mcpNamespace(name: string, description?: string) {
	const sanitized = name.replace(/[^A-Za-z0-9_]/g, "_");
	const nsName = sanitized === "" ? "_" : /^[0-9]/.test(sanitized) ? `_${sanitized}` : sanitized;
	return { name: nsName, description: description?.trim() ? description : `MCP server ${name}` };
}
export type ServerStatus = { name: string; kind: "stdio" | "http" | "builtin" | "ssh"; state: ServerState; toolCount: number; error?: string; exposure: "direct" | "hidden" | "deferred"; description?: string };

type Live = {
	entry: McpEntry;
	status: ServerStatus;
	tools: Tool[];
	client?: McpClient;
	extension: ReturnType<typeof defineExtension>;
	timeoutMs?: number;
};

type RunnerReply = { ok: boolean; tools?: Tool[]; content?: unknown[]; isError?: boolean; error?: { message: string } };

export class McpManager {
	private live = new Map<string, Live>();
	// One in-flight (re)start per server: a manual reconnect and a lazy restart-after-idle-stop
	// for the same server join the same start instead of racing two startBuiltin/startOne calls.
	private restarts = new Map<string, Promise<void>>();
	private builtinRestartEpoch = new Map<string, number>();
	private builtinSnapEpoch = new Map<string, number>();
	private readonly builtin = new Map<string, BuiltinServer>();
	private readonly client: RunnerClient;
	// Runs when the set of servers changes (a server or portal host added, removed or connected), so chats can be re-applied.
	onChange?: () => void;
	constructor(
		private readonly registry: Registry<any>,
		private readonly path: string,
		private readonly runnerUrl: string,
		private readonly runnerToken: string,
		builtins: BuiltinServer[] = [],
		private readonly portal?: PortalConfig,
		fetchImpl?: typeof fetch,
	) {
		this.client = new RunnerClient({ baseUrl: runnerUrl, token: runnerToken, fetchImpl });
		for (const b of builtins) this.builtin.set(b.name, b);
	}

	// Names owned by code: built-in servers, "portal" and the ssh-<host> names when the portal is configured. mcp.json cannot use them.
	private isReserved(name: string): boolean {
		return this.builtin.has(name) || (this.portal !== undefined && (name === PORTAL_SERVER || name.startsWith(SSH_PREFIX)));
	}

	// Loads mcp.json and starts every enabled server. Failures are recorded per server, never thrown.
	// Built-in servers start first. An mcp.json entry that uses a built-in name is refused.
	async start(): Promise<string[]> {
		await Promise.all([...this.builtin.values()].map((b) => this.startBuiltin(b)));
		if (this.portal) await this.refreshHosts();
		const { entries, errors } = readMcpConfig(this.path);
		const own = entries.filter((e) => !this.isReserved(e.name));
		const reserved = entries.filter((e) => this.isReserved(e.name)).map((e) => `"${e.name}" is a built-in server name; rename the mcp.json entry.`);
		await Promise.all(own.map((e) => this.startOne(e)));
		return [...errors, ...reserved];
	}

	// Calls a tool on a ready http server from app code (not from the model). Returns the text of the reply.
	// timeoutMs overrides the 60 s default for app-internal calls that legitimately run longer (e.g. bundling a
	// branch on a remote host for github_push); the model's own tools keep their server timeouts.
	async callTool(server: string, tool: string, args: Record<string, unknown>, timeoutMs = 60_000): Promise<{ isError: boolean; text: string }> {
		const live = this.live.get(server);
		if (!live || live.status.state !== "ready" || !live.client || live.status.kind !== "http") throw new Error(`${server} is not connected.`);
		const result = await live.client.callTool(tool, args, { timeoutMs });
		const text = ((result.content ?? []) as { type?: string; text?: string }[]).map((c) => (c.type === "text" ? c.text ?? "" : "")).join("\n").trim();
		return { isError: result.isError === true, text };
	}

	list(): ServerStatus[] {
		return [...this.live.values()].map((l) => ({ ...l.status }));
	}

	// Adds to mcp.json and starts the server. Returns an error message or undefined.
	async add(name: string, raw: Record<string, unknown>, replace = false): Promise<string | undefined> {
		if (this.isReserved(name)) return `"${name}" is a built-in server name.`;
		const err = addServer(this.path, name, raw, replace);
		if (err) return err;
		// Join any in-flight restart of the old generation first, so it cannot settle after
		// the replacement start below and install its (old-config) extension over it.
		await this.joinRestart(name);
		await this.stopOne(name);
		const checked = readMcpConfig(this.path).entries.find((e) => e.name === name);
		if (checked) await this.startOne(checked);
		this.onChange?.();
		return undefined;
	}

	async remove(name: string): Promise<string | undefined> {
		if (this.live.get(name)?.status.kind === "ssh") return `"${name}" follows the portal's host list; remove the host under Remote access.`;
		if (this.isReserved(name)) return `"${name}" is a built-in server; it cannot be removed.`;
		const err = removeServer(this.path, name);
		if (err) return err;
		// Join any in-flight restart before stopping its live entry: otherwise the start
		// settling after stopOne would install an orphan extension for the removed server.
		await this.joinRestart(name);
		await this.stopOne(name);
		this.onChange?.();
		return undefined;
	}

	async reconnect(name: string): Promise<string | undefined> {
		const l = this.live.get(name);
		if (!l) return `No server named "${name}".`;
		const b = this.builtin.get(name);
		if (b) await this.startCoalesced(name, () => this.startBuiltin(b));
		else if (l.status.kind === "ssh") { await this.stopOne(name); await this.refreshHosts(); }
		else await this.startCoalesced(name, () => this.startOne(l.entry));
		this.onChange?.();
		return undefined;
	}

	// Ephemeral connection test for the Settings form (PLAN MK2): validates the raw config the way add()
	// does, connects, lists tools, then disconnects. Persists nothing, installs nothing, touches no
	// live entry, and never throws for connect failures. Stdio runs under a throwaway runner name and
	// is stopped in a finally; http uses a throwaway client, closed in a finally (a leaked client
	// leaks its GET stream). The whole test runs against a 25 s deadline (reviewer F1): per-request
	// timeouts alone let sequential connect+listTools steps overrun the browser wsRequester's 30 s
	// timeout (false-negative for slow-but-valid servers) and leave paths with no library timer
	// (e.g. the notifications/initialized POST inside connect) unbounded.
	async testConnection(name: string, raw: Record<string, unknown>): Promise<{ ok: true; tools: string[] } | { ok: false; error: string }> {
		const checked = checkServer(name, raw);
		if ("error" in checked) return { ok: false, error: checked.error };
		const entry = checked.entry;
		const withDeadline = async <T>(work: Promise<T>): Promise<T> => {
			let timer: ReturnType<typeof setTimeout> | undefined;
			try {
				return await Promise.race([work, new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error("Connection test timed out after 25s.")), 25_000); })]);
			} finally { if (timer) clearTimeout(timer); }
		};
		try {
			if ("command" in entry.config) {
				let ephemeral = `__mcp_test_${randomUUID().slice(0, 12)}`;
				while (this.live.has(ephemeral) || this.builtin.has(ephemeral)) ephemeral = `__mcp_test_${randomUUID().slice(0, 12)}`;
				const testEntry = { name: ephemeral, config: { ...entry.config, timeoutMs: 20_000 } } as McpEntry;
				try {
					const tools = await withDeadline(this.runnerStart(testEntry));
					return { ok: true, tools: tools.map((t) => t.name) };
				} finally {
					await this.runner("stop", { name: ephemeral }, 5_000).catch(() => {});
				}
			}
			const config = entry.config as McpServerConfig & { url: string; headers?: Record<string, string> };
			const transport = new StreamableHttpTransport({ url: config.url, headers: config.headers });
			const client = new McpClient({ name: "pi-durable-web", version: "1.0.0", requestTimeoutMs: Math.min(config.timeout ?? 60, 20) * 1000 });
			try {
				const tools = await withDeadline((async () => { await client.connect(transport); return client.listTools(); })());
				return { ok: true, tools: tools.map((t) => t.name) };
			} finally {
				// Guarded close: after a deadline rejection the transport may be wedged (e.g. a
				// never-answered notification POST); never let close() hang the reply.
				await Promise.race([client.close().catch(() => {}), new Promise<void>((r) => setTimeout(r, 3_000))]);
			}
		} catch (error) {
			return { ok: false, error: error instanceof Error ? error.message : String(error) };
		}
	}

	async stopAll(): Promise<void> {
		// Join in-flight restarts before stopping (over the union of live and restarting
		// names), so a start settling during stopAll cannot install an orphan.
		const names = new Set([...this.live.keys(), ...this.restarts.keys()]);
		await Promise.all([...names].map(async (n) => {
			await this.joinRestart(n);
			await this.stopOne(n);
		}));
	}

	private async startOne(entry: McpEntry): Promise<void> {
		await this.stopOne(entry.name, true);
		const exposure = entry.config.exposure === "hidden" ? "hidden" : entry.config.exposure === "deferred" ? "deferred" : "direct";
		const kind = "command" in entry.config ? "stdio" : "http";
		const status: ServerStatus = { name: entry.name, kind, state: "connecting", toolCount: 0, exposure, description: entry.config.description };
		const live: Live = { entry, status, tools: [], extension: defineExtension({ name: `mcp:${entry.name}`, namespace: mcpNamespace(entry.name, entry.config.description), tools: [] }) };
		this.live.set(entry.name, live);
		try {
			const tools = kind === "stdio" ? await this.runnerStart(entry) : await this.httpConnect(live, entry.config as McpServerConfig & { url: string });
			// Removed (or replaced) while connecting: this generation must never install.
			if (this.live.get(entry.name) !== live) { await this.discardSuperseded(entry.name, live); return; }
			live.tools = tools;
			live.extension = defineExtension({ name: `mcp:${entry.name}`, namespace: mcpNamespace(entry.name, entry.config.description), tools: tools.map((t) => this.toolFor(entry.name, t, exposure, live)) });
			this.registry.install(live.extension);
			status.toolCount = tools.length;
			status.state = "ready";
		} catch (error) {
			if (this.live.get(entry.name) !== live) { await this.discardSuperseded(entry.name, live); return; }
			// MCP-KEEP: the restart failed, so the kept previous generation must not stay listed.
			// live.extension is the not-yet-installed new generation; uninstall works by name and
			// removes the kept one installed under the same name.
			try { this.registry.uninstall(live.extension); } catch {}
			status.state = "error";
			status.error = error instanceof Error ? error.message : String(error);
		}
	}

	// Brings the ssh-<host> servers in line with the locally configured host list. Hosts that disappear are
	// removed; new hosts start. A failed host list keeps the current servers.
	async refreshHosts(): Promise<void> {
		if (!this.portal) return;
		let hosts: string[];
		try { hosts = await this.portal.listHostNames(); } catch { return; }
		let changed = false;
		for (const name of [...this.live.keys()]) {
			if (!name.startsWith(SSH_PREFIX)) continue;
			if (this.live.get(name)?.status.kind !== "ssh") continue;
			if (!hosts.includes(name.slice(SSH_PREFIX.length))) { await this.stopOne(name); changed = true; }
		}
		for (const host of hosts) {
			if (this.live.has(SSH_PREFIX + host)) continue;
			await this.startSsh(host);
			changed = true;
		}
		if (changed) this.onChange?.();
	}

	// One server per configured host. Its only tool is remote_exec with the host argument fixed to this host, so
	// the model cannot pick another host. The base schema is remote_exec with host + command (no timeout_ms);
	// sshSchema strips the host property.
	private async startSsh(host: string): Promise<void> {
		const name = SSH_PREFIX + host;
		const status: ServerStatus = { name, kind: "ssh", state: "connecting", toolCount: 0, exposure: "direct", description: `Run commands on ${host} over SSH.` };
		const live: Live = { entry: { name, config: {} } as McpEntry, status, tools: [], extension: defineExtension({ name: `mcp:${name}`, namespace: mcpNamespace(name, status.description), tools: [] }) };
		this.live.set(name, live);
		const baseSchema = { type: "object", properties: { host: { type: "string" }, command: { type: "string" } }, required: ["host", "command"] };
		const inputSchema = sshSchema(baseSchema);
		const hasTimeoutMs = typeof inputSchema.properties === "object" && inputSchema.properties !== null && "timeout_ms" in (inputSchema.properties as Record<string, unknown>);
		const toolName = `mcp__${name}__remote_exec`;
		if (toolName.length > MAX_TOOL_NAME) {
			status.state = "error";
			// The host is the only variable part of the tool name, so this is the longest host that fits.
			const max = MAX_TOOL_NAME - `mcp__${SSH_PREFIX}__remote_exec`.length;
			status.error = `Host name is too long for a model tool name (max ${max} characters).`;
			return;
		}
		const description = `Run a shell command on the remote host "${host}" over SSH. Output may be truncated; the result reports the exit code or timeout.`;
		const tool = { name: "remote_exec", description, inputSchema } as unknown as Tool;
		const def = defineTool({
			name: toolName,
			description,
			parameters: unsafe<Record<string, unknown>>(inputSchema),
			// Phase 2 codemode: both-callable, so scripts can reach remote_exec too (still direct for the model).
			callers: ["model", "tools"],
			execute: async (args: Record<string, unknown>) => {
				const command = args.command;
				if (typeof command !== "string" || command.trim() === "") {
					return { output: [{ type: "text", text: "A non-empty command is required." }] as any, isError: true };
				}
				const timeoutMs = hasTimeoutMs && typeof args.timeout_ms === "number" && args.timeout_ms > 0 ? args.timeout_ms : undefined;
				try {
					const r = await this.portal!.runExec(host, command, timeoutMs);
					const text = [r.stdout, r.stderr ? `[stderr]\n${r.stderr}` : null, r.timedOut ? "(timed out)" : r.exitCode !== null ? `(exit code ${r.exitCode})` : null, r.truncated ? "(output truncated)" : null].filter(Boolean).join("\n") || "(no output)";
					return { output: [{ type: "text", text }] as any, isError: r.timedOut || (r.exitCode !== null && r.exitCode !== 0) };
				} catch (error) {
					return { output: [{ type: "text", text: `SSH exec on "${host}" failed: ${error instanceof Error ? error.message : String(error)}` }] as any, isError: true };
				}
			},
		} as any);
		live.tools = [tool];
		live.extension = defineExtension({ name: `mcp:${name}`, namespace: mcpNamespace(name, status.description), tools: [def] });
		this.registry.install(live.extension);
		status.toolCount = 1;
		status.state = "ready";
	}

	// Starts a built-in server. App builtins run as a local stdio child with a minimal environment (nothing
	// is inherited, so no API key). Runner builtins (b.runner) instead start through the runner as a stdio
	// server, so they see the workspace volume inside the sandbox; their kind is "stdio" so calls route there.
	private async startBuiltin(b: BuiltinServer): Promise<void> {
		await this.stopOne(b.name, true);
		const kind = b.runner ? "stdio" : "builtin";
		const status: ServerStatus = { name: b.name, kind, state: "connecting", toolCount: 0, exposure: "direct", description: b.description };
		// Dynamic env/files are resolved at every (re)start so a settings save + restartBuiltin picks them up;
		// a failing resolver falls back to the static env alone rather than failing the server.
		const snapEpoch = this.builtinRestartEpoch.get(b.name) ?? 0;
		const snap = await Promise.resolve().then(() => b.spawnNow?.()).catch(() => undefined);
		this.builtinSnapEpoch.set(b.name, snapEpoch);
		const extraEnv = snap?.env ?? {};
		const files = snap?.files;
		const entry = { name: b.name, config: { command: b.command, args: b.args, env: { ...b.env, ...extraEnv }, description: b.description, ...(b.timeoutMs ? { timeoutMs: b.timeoutMs } : {}), ...(b.internet ? { internet: true } : {}), ...(files && Object.keys(files).length > 0 ? { files } : {}) } } as McpEntry;
		const live: Live = { entry, status, tools: [], extension: defineExtension({ name: `mcp:${b.name}`, namespace: mcpNamespace(b.name, b.description), tools: [] }), timeoutMs: b.timeoutMs };
		this.live.set(b.name, live);
		try {
			let tools: Tool[];
			if (b.runner) {
				tools = await this.runnerStart(entry);
			} else {
				const client = new McpClient({ name: "pi-durable-web", version: "1.0.0", requestTimeoutMs: b.timeoutMs ?? 60_000 });
				live.client = client;
				await client.connect(new StdioTransport({ command: b.command, args: b.args, inheritEnv: false, env: b.env, stderr: "pipe", maxStderrBytes: 8192 }));
				tools = await client.listTools();
			}
			// Removed/superseded while connecting: never install (see startOne).
			if (this.live.get(b.name) !== live) { await this.discardSuperseded(b.name, live); return; }
			if (b.allowedTools) tools = tools.filter((t) => b.allowedTools!.has(t.name));
			live.tools = tools;
			live.extension = defineExtension({ name: `mcp:${b.name}`, namespace: mcpNamespace(b.name, b.description), tools: tools.map((t) => this.toolFor(b.name, t, "direct", live)) });
			this.registry.install(live.extension);
			status.toolCount = tools.length;
			status.state = "ready";
		} catch (error) {
			if (this.live.get(b.name) !== live) { await this.discardSuperseded(b.name, live); return; }
			// MCP-KEEP: failed restart — uninstall by name removes the kept previous generation
			// (live.extension is the not-yet-installed new generation; see startOne).
			try { this.registry.uninstall(live.extension); } catch {}
			status.state = "error";
			status.error = error instanceof Error ? error.message : String(error);
		}
	}

	// Restarts one built-in now (a settings save): bump the restart epoch ONCE, then join/start until a
	// start whose spawn snapshot resolved at or after that bump has completed. startBuiltin records the
	// snapshot epoch it read (builtinSnapEpoch); a joined pre-save start therefore cannot satisfy a later
	// save, and concurrent callers share the bump comparison instead of invalidating each other.
	async restartBuiltin(name: string): Promise<boolean> {
		const b = this.builtin.get(name);
		if (!b) return false;
		const epoch = (this.builtinRestartEpoch.get(name) ?? 0) + 1;
		this.builtinRestartEpoch.set(name, epoch);
		for (;;) {
			await this.startCoalesced(name, () => this.startBuiltin(b));
			if (!this.builtin.get(name)) return false;
			if ((this.builtinSnapEpoch.get(name) ?? 0) >= epoch) break;
		}
		return true;
	}

	private async stopOne(name: string, keepTools = false): Promise<void> {
		const l = this.live.get(name);
		if (!l) return;
		this.live.delete(name);
		// MCP-KEEP: a restart passes keepTools so the previous generation stays installed (listed)
		// until the new generation replaces it by name; the start catch paths uninstall by name
		// when a restart fails. remove/stopAll/add-replace/ssh-host removal keep uninstalling here.
		if (!keepTools) { try { this.registry.uninstall(l.extension); } catch {} }
		if (l.client) await l.client.close().catch(() => {});
		if (l.status.kind === "stdio") await this.runner("stop", { name }).catch(() => {});
	}

	private async httpConnect(live: Live, config: McpServerConfig & { url: string; headers?: Record<string, string> }, timeoutS?: number): Promise<Tool[]> {
		const transport = new StreamableHttpTransport({ url: config.url, headers: config.headers });
		const client = new McpClient({ name: "pi-durable-web", version: "1.0.0", requestTimeoutMs: (config.timeout ?? timeoutS ?? 60) * 1000 });
		live.client = client;
		await client.connect(transport);
		return client.listTools();
	}

	private async runnerStart(entry: McpEntry): Promise<Tool[]> {
		const c = entry.config as McpServerConfig & { command: string; args?: string[]; env?: Record<string, string>; cwd?: string; internet?: boolean; timeoutMs?: number; files?: Record<string, string> };
		// internet: per-server switch (mcp.json, set in Settings). Off means the server has no network in the runner's sandbox.
		const reply = await this.runner("start", { name: entry.name, command: c.command, args: c.args, env: c.env, cwd: c.cwd, internet: c.internet === true, timeoutMs: c.timeoutMs, ...(c.files ? { files: c.files } : {}) }, c.timeoutMs);
		return reply.tools ?? [];
	}

	// Waits for the in-flight (re)start of one server to settle (errors swallowed: startOne/
	// startBuiltin record failures in status instead of rejecting). remove/add/stopAll join
	// through here so they never delete the live entry under a start that then installs an
	// orphan extension for a server that is gone (or has been replaced). Bounded at 25s (the
	// testConnection deadline precedent): an HTTP connect can wedge on a path with no library
	// timer (see testConnection), and an unbounded join would hang the caller where stopOne's
	// client.close() used to abort it. On timeout the caller proceeds to stopOne and the
	// identity guard discards the generation when it eventually settles, so the bound cannot
	// reintroduce an orphan.
	private joinTimeoutMs = 25_000;
	private async joinRestart(name: string): Promise<void> {
		const pending = this.restarts.get(name);
		if (!pending) return;
		let timer: ReturnType<typeof setTimeout> | undefined;
		try {
			await Promise.race([
				pending.catch(() => {}),
				new Promise<void>((resolve) => { timer = setTimeout(resolve, this.joinTimeoutMs); }),
			]);
		} finally { if (timer) clearTimeout(timer); }
	}

	// A generation whose connect settled after stopOne deleted (or a replacement superseded)
	// its live entry must never install. Close its client; stop the runner instance only when
	// no replacement live owns the runner name (a replacement's own start (re)starts it, so an
	// orphan stopping it by name would kill the replacement).
	private async discardSuperseded(name: string, live: Live): Promise<void> {
		const stopRunner = live.status.kind === "stdio" && !this.live.get(name);
		if (live.client) await live.client.close().catch(() => {});
		if (stopRunner) await this.runner("stop", { name }).catch(() => {});
	}

	// Runs start(), or joins the start already in flight for this server, so concurrent restarts
	// (lazy restart-on-idle-stop and manual reconnect) coalesce into one runner start.
	private async startCoalesced(name: string, start: () => Promise<void>): Promise<void> {
		const existing = this.restarts.get(name);
		if (existing) { await existing; return; }
		const pending = start();
		this.restarts.set(name, pending);
		try { await pending; } finally { if (this.restarts.get(name) === pending) this.restarts.delete(name); }
	}

	// A runner stdio call failed with exactly "server is not running": the runner idle-stopped the
	// instance after 120s (or timeout-stopped it), and the attempt provably never executed — callTool
	// in runner/mcp.ts throws that before calling the tool. Restart the server once (coalesced with
	// any concurrent restart/reconnect; builtins via startBuiltin, mcp.json stdio servers via
	// startOne, as reconnect does) and retry the call once BY NAME on the fresh instance inside this
	// same execute, so the caller's scope context is unchanged; the snapshot tool is never re-fetched
	// or re-executed (that would recurse). Returns undefined when no retry may happen — the server
	// was removed under the in-flight call (no current live to restart), the restart failed, the tool is absent after
	// restart, or the retry itself failed — and the caller surfaces the original error. Exactly one
	// restart and one retry, never a loop.
	private async retryAfterRestart(server: string, toolName: string, args: Record<string, unknown>): Promise<{ output: any; isError: boolean } | undefined> {
		const builtin = this.builtin.get(server);
		try {
			const pending = this.restarts.get(server);
			if (pending) await pending;
			else {
				// Restart the CURRENT live generation, not only the captured one: a snapshot tool
				// object outlives a restart (every restart replaces the live object), so requiring
				// captured === current would make the lazy restart one-shot per tool object and a
				// second idle stop within the same long turn would fail again. A removed server has
				// no current live at all, so bailing here still never resurrects a removed server.
				const current = this.live.get(server);
				if (!current) return undefined;
				await this.startCoalesced(server, () => builtin ? this.startBuiltin(builtin) : this.startOne(current.entry));
			}
		} catch { return undefined; }
		const fresh = this.live.get(server);
		if (!fresh || fresh.status.kind !== "stdio" || fresh.status.state !== "ready" || !fresh.tools.some((t) => t.name === toolName)) return undefined;
		try {
			const reply = await this.runner("call", { name: server, tool: toolName, arguments: args }, fresh.timeoutMs);
			return { output: (reply.content ?? []) as any, isError: reply.isError === true };
		} catch { return undefined; }
	}

	private toolFor(server: string, tool: Tool, exposure: "direct" | "hidden" | "deferred", live: Live) {
		return defineTool({
			name: `mcp__${server}__${tool.name}`,
			description: tool.description ?? "",
			parameters: unsafe<Record<string, unknown>>((tool.inputSchema ?? { type: "object", properties: {} }) as Record<string, unknown>),
			// Phase 2 codemode: direct and deferred tools are both-callable (model directly, scripts via
			// codemode; a deferred tool's model offering still waits until it is loaded, per `deferred`
			// below). Hidden stays tools-only. Builtins come through here as "direct", so they inherit this.
			callers: exposure === "hidden" ? ["tools"] : ["model", "tools"],
			...(exposure === "deferred" ? { deferred: true as const } : {}),
			execute: async (args: Record<string, unknown>) => {
				try {
					if (live.status.kind === "stdio") {
						const reply = await this.runner("call", { name: server, tool: tool.name, arguments: args }, live.timeoutMs);
						return { output: (reply.content ?? []) as any, isError: reply.isError === true };
					}
					const result = await live.client!.callTool(tool.name, args, { timeoutMs: live.timeoutMs ?? 60_000 });
					return { output: toLlmContent(result) as any, isError: result.isError === true };
				} catch (error) {
					const message = error instanceof Error ? error.message : String(error);
					// Runner stdio servers idle-stop after 120s in the runner; the first call after that
					// fails with exactly "server is not running" and used to surface for every chat until
					// a manual reconnect or app restart. Restart once and retry once (stdio branch only:
					// an HTTP/local tool raising the same words must not trigger a runner start).
					if (live.status.kind === "stdio" && message === "server is not running") {
						const retried = await this.retryAfterRestart(server, tool.name, args);
						if (retried) return retried;
					}
					return { output: [{ type: "text", text: message }] as any, isError: true };
				}
			},
		} as any);
	}

	private async runner(op: string, body: unknown, timeoutMs?: number): Promise<RunnerReply> {
		const res = await this.client.request(`/v1/mcp/${op}`, {
			method: "POST",
			headers: { "content-type": "application/json", authorization: `Bearer ${this.runnerToken}` },
			body: JSON.stringify(body),
			// The fetch timeout must outlast the server's own call timeout, or the app would abort first.
			signal: AbortSignal.timeout((timeoutMs ?? 60_000) + 30_000),
		});
		const reply = (await res.json()) as RunnerReply;
		if (!reply.ok) throw new Error(reply.error?.message ?? `runner returned ${res.status}`);
		return reply;
	}
}
