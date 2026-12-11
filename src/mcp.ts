// MCP servers for the chat. Stdio servers run in the runner (POST /v1/mcp/*); http servers are reached from here.
// Each server becomes one pi-durable extension named mcp:<server>, with tools named mcp__<server>__<tool>.
// Exposure: "direct" (default) offers the tools to the model; "hidden" keeps them callable by programs only.
import { McpClient, StdioTransport, StreamableHttpTransport, toLlmContent, type McpServerConfig, type Tool } from "@earendil-works/pi-mcp";
import { defineExtension, defineTool, type Registry } from "@earendil-works/pi-durable";
import { unsafe } from "@earendil-works/pi-schema";
import { readFileSync } from "node:fs";
import { readMcpConfig, addServer, removeServer, type McpEntry } from "./mcp-config.js";

export type ServerState = "connecting" | "ready" | "error" | "stopped";
// Built-in servers are configured in code, not mcp.json. Their names are reserved.
// A builtin with runner:true runs as a stdio server in the runner (like mcp.json stdio entries), not in
// this process: it needs the workspace volume / sandbox and must not run untrusted code next to the API key.
// allowedTools, when set, filters the tools the server advertises down to that allowlist.
// timeoutMs, when set, is the per-call timeout for this server (default 60 s).
// internet, when true, lets a runner builtin reach the internet through the runner's filtered egress (Gradle downloads).
export type BuiltinServer = { name: string; command: string; args: string[]; env: Record<string, string>; description?: string; runner?: boolean; allowedTools?: ReadonlySet<string>; timeoutMs?: number; internet?: boolean };
// The portal server (portal-mcp-server, remote machines over SSH) is an http server configured in code, not mcp.json.
// Its bearer token is read from a file at each connect, so a rotated token needs only a reconnect. The token never
// reaches the browser (mcp-list shows configs from mcp.json only).
export const PORTAL_SERVER = "portal";
/**
 * Portal tools the model may call (allowlist; anything else the portal server advertises is not installed).
 * remote_exec runs a command on a host the user configured and confirmed. Not allowed: local_exec (runs a shell
 * in the portal container, which holds the SSH key) and hosts (changes the host list without the app's
 * re-auth, fingerprint confirmation or audit log).
 */
export const PORTAL_ALLOWED_TOOLS: ReadonlySet<string> = new Set(["remote_exec"]);
// hosts() lists the host names the portal knows. Each one becomes its own server, ssh-<host>, so it can be switched on or off.
export type PortalConfig = { url: string; tokenFile: string; hosts?: () => Promise<string[]> };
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
export type ServerStatus = { name: string; kind: "stdio" | "http" | "builtin" | "ssh"; state: ServerState; toolCount: number; error?: string; exposure: "direct" | "hidden"; description?: string };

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
	private portalRetry?: NodeJS.Timeout;
	private readonly builtin = new Map<string, BuiltinServer>();
	// Runs when the set of servers changes (a server or portal host added, removed or connected), so chats can be re-applied.
	onChange?: () => void;
	constructor(
		private readonly registry: Registry<any>,
		private readonly path: string,
		private readonly runnerUrl: string,
		private readonly runnerToken: string,
		builtins: BuiltinServer[] = [],
		private readonly portal?: PortalConfig,
	) {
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
		if (this.portal) await this.startPortal();
		const { entries, errors } = readMcpConfig(this.path);
		const own = entries.filter((e) => !this.isReserved(e.name));
		const reserved = entries.filter((e) => this.isReserved(e.name)).map((e) => `"${e.name}" is a built-in server name; rename the mcp.json entry.`);
		await Promise.all(own.map((e) => this.startOne(e)));
		return [...errors, ...reserved];
	}

	// Calls a tool on a ready http server from app code (not from the model). Returns the text of the reply.
	// timeoutMs overrides the 60 s default for app-internal calls that legitimately run longer (e.g. bundling a
	// branch on a remote host for git_push); the model's own tools keep their server timeouts.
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
		await this.stopOne(name);
		this.onChange?.();
		return undefined;
	}

	async reconnect(name: string): Promise<string | undefined> {
		const l = this.live.get(name);
		if (!l) return `No server named "${name}".`;
		const b = this.builtin.get(name);
		if (b) await this.startBuiltin(b);
		else if (name === PORTAL_SERVER && this.portal) await this.startPortal();
		else if (l.status.kind === "ssh") { await this.stopOne(name); await this.refreshHosts(); }
		else await this.startOne(l.entry);
		this.onChange?.();
		return undefined;
	}

	async stopAll(): Promise<void> {
		clearTimeout(this.portalRetry);
		await Promise.all([...this.live.keys()].map((n) => this.stopOne(n)));
	}

	private async startOne(entry: McpEntry): Promise<void> {
		await this.stopOne(entry.name);
		const exposure = entry.config.exposure === "hidden" ? "hidden" : "direct";
		const kind = "command" in entry.config ? "stdio" : "http";
		const status: ServerStatus = { name: entry.name, kind, state: "connecting", toolCount: 0, exposure, description: entry.config.description };
		const live: Live = { entry, status, tools: [], extension: defineExtension({ name: `mcp:${entry.name}`, tools: [] }) };
		this.live.set(entry.name, live);
		try {
			const tools = kind === "stdio" ? await this.runnerStart(entry) : await this.httpConnect(live, entry.config as McpServerConfig & { url: string });
			live.tools = tools;
			live.extension = defineExtension({ name: `mcp:${entry.name}`, tools: tools.map((t) => this.toolFor(entry.name, t, exposure, live)) });
			this.registry.install(live.extension);
			status.toolCount = tools.length;
			status.state = "ready";
		} catch (error) {
			status.state = "error";
			status.error = error instanceof Error ? error.message : String(error);
		}
	}

	// Connects to the portal server over Streamable HTTP with the bearer token from the token file (read now, not at boot).
	private async startPortal(): Promise<void> {
		const cfg = this.portal!;
		clearTimeout(this.portalRetry);
		await this.stopOne(PORTAL_SERVER);
		// The portal entry only holds the connection. Its tools are used through the per-host ssh-<host> servers.
		const status: ServerStatus = { name: PORTAL_SERVER, kind: "http", state: "connecting", toolCount: 0, exposure: "direct", description: "Remote machines over SSH (portal-mcp-server). Switch each host on or off under its ssh-<host> entry." };
		const live: Live = { entry: { name: PORTAL_SERVER, config: { url: cfg.url } } as McpEntry, status, tools: [], extension: defineExtension({ name: `mcp:${PORTAL_SERVER}`, tools: [] }) };
		this.live.set(PORTAL_SERVER, live);
		try {
			const token = readFileSync(cfg.tokenFile, "utf8").trim();
			if (!token) throw new Error("portal token file is empty");
			const tools = await this.httpConnect(live, { url: cfg.url, headers: { authorization: `Bearer ${token}` } } as McpServerConfig & { url: string; headers: Record<string, string> }, 120);
			const allowed = tools.filter((t) => PORTAL_ALLOWED_TOOLS.has(t.name));
			live.tools = allowed;
			status.toolCount = allowed.length;
			status.state = "ready";
			await this.refreshHosts();
			this.onChange?.();
		} catch (error) {
			status.state = "error";
			status.error = error instanceof Error ? error.message : String(error);
			await this.refreshHosts();
			// The portal container may still be starting: retry every 10 s until it connects or is reconfigured.
			this.portalRetry = setTimeout(() => void this.startPortal(), 10_000);
			this.portalRetry.unref();
		}
	}

	// Brings the ssh-<host> servers in line with the portal's host list. Hosts that disappear are removed; new hosts start.
	// While the portal is not ready, no ssh-<host> servers exist. A failed host list keeps the current servers.
	async refreshHosts(): Promise<void> {
		const portal = this.live.get(PORTAL_SERVER);
		let hosts: string[] = [];
		if (portal?.status.state === "ready" && this.portal?.hosts) {
			try { hosts = await this.portal.hosts(); } catch { return; }
		}
		let changed = false;
		for (const name of [...this.live.keys()]) {
			if (this.live.get(name)?.status.kind !== "ssh") continue;
			if (!hosts.includes(name.slice(SSH_PREFIX.length))) { await this.stopOne(name); changed = true; }
		}
		for (const host of hosts) {
			if (this.live.has(SSH_PREFIX + host)) continue;
			await this.startSsh(host, portal!);
			changed = true;
		}
		if (changed) this.onChange?.();
	}

	// One server per portal host. Its only tool is remote_exec with the host argument fixed to this host, so the model cannot pick another host.
	private async startSsh(host: string, portal: Live): Promise<void> {
		const name = SSH_PREFIX + host;
		const status: ServerStatus = { name, kind: "ssh", state: "connecting", toolCount: 0, exposure: "direct", description: `Run commands on ${host} over SSH.` };
		const live: Live = { entry: { name, config: {} } as McpEntry, status, tools: [], extension: defineExtension({ name: `mcp:${name}`, tools: [] }) };
		this.live.set(name, live);
		const remote = portal.tools.find((t) => t.name === "remote_exec");
		if (!remote) { status.state = "error"; status.error = "The portal does not offer remote_exec."; return; }
		const toolName = `mcp__${name}__${remote.name}`;
		if (toolName.length > MAX_TOOL_NAME) {
			status.state = "error";
			// The host is the only variable part of the tool name, so this is the longest host that fits.
			const max = MAX_TOOL_NAME - `mcp__${SSH_PREFIX}__${remote.name}`.length;
			status.error = `Host name is too long for a model tool name (max ${max} characters).`;
			return;
		}
		const tool = { ...remote, name: remote.name, inputSchema: sshSchema(remote.inputSchema) } as Tool;
		const def = defineTool({
			name: toolName,
			description: `Run a command on ${host}. ${remote.description ?? ""}`.trim(),
			parameters: unsafe<Record<string, unknown>>((tool.inputSchema ?? { type: "object", properties: {} }) as Record<string, unknown>),
			callers: ["model"],
			execute: async (args: Record<string, unknown>) => {
				const client = this.live.get(PORTAL_SERVER)?.client;
				if (!client) return { output: [{ type: "text", text: "The portal is not connected." }] as any, isError: true };
				try {
					const result = await client.callTool("remote_exec", { ...args, host }, { timeoutMs: 60_000 });
					return { output: toLlmContent(result) as any, isError: result.isError === true };
				} catch (error) {
					return { output: [{ type: "text", text: error instanceof Error ? error.message : String(error) }] as any, isError: true };
				}
			},
		} as any);
		live.tools = [tool];
		live.extension = defineExtension({ name: `mcp:${name}`, tools: [def] });
		this.registry.install(live.extension);
		status.toolCount = 1;
		status.state = "ready";
	}

	// Starts a built-in server. App builtins run as a local stdio child with a minimal environment (nothing
	// is inherited, so no API key). Runner builtins (b.runner) instead start through the runner as a stdio
	// server, so they see the workspace volume inside the sandbox; their kind is "stdio" so calls route there.
	private async startBuiltin(b: BuiltinServer): Promise<void> {
		await this.stopOne(b.name);
		const kind = b.runner ? "stdio" : "builtin";
		const status: ServerStatus = { name: b.name, kind, state: "connecting", toolCount: 0, exposure: "direct", description: b.description };
		const entry = { name: b.name, config: { command: b.command, args: b.args, env: b.env, description: b.description, ...(b.timeoutMs ? { timeoutMs: b.timeoutMs } : {}), ...(b.internet ? { internet: true } : {}) } } as McpEntry;
		const live: Live = { entry, status, tools: [], extension: defineExtension({ name: `mcp:${b.name}`, tools: [] }), timeoutMs: b.timeoutMs };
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
			if (b.allowedTools) tools = tools.filter((t) => b.allowedTools!.has(t.name));
			live.tools = tools;
			live.extension = defineExtension({ name: `mcp:${b.name}`, tools: tools.map((t) => this.toolFor(b.name, t, "direct", live)) });
			this.registry.install(live.extension);
			status.toolCount = tools.length;
			status.state = "ready";
		} catch (error) {
			status.state = "error";
			status.error = error instanceof Error ? error.message : String(error);
		}
	}

	private async stopOne(name: string): Promise<void> {
		const l = this.live.get(name);
		if (!l) return;
		this.live.delete(name);
		try { this.registry.uninstall(l.extension); } catch {}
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
		const c = entry.config as McpServerConfig & { command: string; args?: string[]; env?: Record<string, string>; cwd?: string; internet?: boolean; timeoutMs?: number };
		// internet: per-server switch (mcp.json, set in Settings). Off means the server has no network in the runner's sandbox.
		const reply = await this.runner("start", { name: entry.name, command: c.command, args: c.args, env: c.env, cwd: c.cwd, internet: c.internet === true, timeoutMs: c.timeoutMs }, c.timeoutMs);
		return reply.tools ?? [];
	}

	private toolFor(server: string, tool: Tool, exposure: "direct" | "hidden", live: Live) {
		return defineTool({
			name: `mcp__${server}__${tool.name}`,
			description: tool.description ?? "",
			parameters: unsafe<Record<string, unknown>>((tool.inputSchema ?? { type: "object", properties: {} }) as Record<string, unknown>),
			callers: exposure === "hidden" ? ["tools"] : ["model"],
			execute: async (args: Record<string, unknown>) => {
				try {
					if (live.status.kind === "stdio") {
						const reply = await this.runner("call", { name: server, tool: tool.name, arguments: args }, live.timeoutMs);
						return { output: (reply.content ?? []) as any, isError: reply.isError === true };
					}
					const result = await live.client!.callTool(tool.name, args, { timeoutMs: live.timeoutMs ?? 60_000 });
					return { output: toLlmContent(result) as any, isError: result.isError === true };
				} catch (error) {
					return { output: [{ type: "text", text: error instanceof Error ? error.message : String(error) }] as any, isError: true };
				}
			},
		} as any);
	}

	private async runner(op: string, body: unknown, timeoutMs?: number): Promise<RunnerReply> {
		const res = await fetch(`${this.runnerUrl}/v1/mcp/${op}`, {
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
