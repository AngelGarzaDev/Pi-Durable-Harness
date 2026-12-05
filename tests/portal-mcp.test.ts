// The portal server is an http MCP server configured in code. Checks: it connects with the bearer token from the file,
// the portal entry only holds the connection; each host in its host list becomes an ssh-<host> server whose only tool is
// mcp__ssh-<host>__remote_exec (host argument fixed), a rotated token works after reconnect, a bad or missing token is an error,
// and mcp.json cannot take the name "portal" while the portal is configured.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRegistry } from "@earendil-works/pi-durable";
import { McpManager } from "../src/mcp.ts";

const TOOLS = [
	{ name: "remote_exec", description: "Run a command on a host", inputSchema: { type: "object", properties: { host: { type: "string" }, command: { type: "string" } }, required: ["host", "command"] } },
	{ name: "local_exec", description: "Run a command inside the portal container", inputSchema: { type: "object", properties: { command: { type: "string" } }, required: ["command"] } },
	{ name: "hosts", description: "Change the host list", inputSchema: { type: "object", properties: { action: { type: "string" } } } },
];
let server: Server;
let url = "";
let dir = "";
let validToken = "";
const authSeen: string[] = [];
const toolNames = (r: ReturnType<typeof createRegistry>) => r.snapshot().tools().map((x) => x.tool.name);
const HOSTS = async () => ["lab"];

const fixtureHandler: Parameters<typeof createServer>[1] = (req, res) => {
	let body = "";
	req.on("data", (c) => (body += c));
	req.on("end", () => {
		const auth = req.headers.authorization ?? "";
		authSeen.push(auth);
		if (auth !== `Bearer ${validToken}`) { res.writeHead(401).end("unauthorized"); return; }
		const msg = JSON.parse(body || "{}");
		if (msg.id === undefined) { res.writeHead(202).end(); return; }
		const send = (result: unknown) => {
			res.writeHead(200, { "content-type": "application/json" });
			res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }));
		};
		if (msg.method === "initialize") return send({ protocolVersion: msg.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "portal-fixture", version: "1.0.0" } });
		if (msg.method === "tools/list") return send({ tools: TOOLS });
		if (msg.method === "tools/call") return send({ content: [{ type: "text", text: `ran ${msg.params.arguments.command} on ${msg.params.arguments.host}` }], isError: false });
		res.writeHead(200, { "content-type": "application/json" });
		res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "no" } }));
	});
};

before(async () => {
	validToken = "v".repeat(48);
	server = createServer(fixtureHandler);
	await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
	url = `http://127.0.0.1:${(server.address() as { port: number }).port}/mcp`;
	dir = mkdtempSync(join(tmpdir(), "portal-mcp-"));
});

after(() => server?.close());

test("portal that is still starting is retried until it connects", async () => {
	// Reserve a free port, then close it so nothing listens when the app starts.
	const probe = createServer();
	await new Promise<void>((r) => probe.listen(0, "127.0.0.1", () => r()));
	const port = (probe.address() as { port: number }).port;
	await new Promise<void>((r) => probe.close(() => r()));
	const late = join(dir, "late-token");
	writeFileSync(late, `${validToken}\n`);
	const path = join(dir, "late-mcp.json");
	writeFileSync(path, JSON.stringify({ mcpServers: {} }));
	const registry = createRegistry();
	const mcp = new McpManager(registry, path, "http://127.0.0.1:9", "t".repeat(48), [], { url: `http://127.0.0.1:${port}/mcp`, tokenFile: late, hosts: HOSTS });
	await mcp.start();
	assert.equal(mcp.list().find((s) => s.name === "portal")?.state, "error");
	const lateServer = createServer(fixtureHandler);
	await new Promise<void>((r) => lateServer.listen(port, "127.0.0.1", () => r()));
	try {
		const deadline = Date.now() + 25_000;
		while (Date.now() < deadline && mcp.list().find((s) => s.name === "portal")?.state !== "ready") await new Promise((r) => setTimeout(r, 300));
		assert.equal(mcp.list().find((s) => s.name === "portal")?.state, "ready");
		assert.ok(toolNames(registry).includes("mcp__ssh-lab__remote_exec"));
	} finally {
		await mcp.stopAll();
		await new Promise<void>((r) => lateServer.close(() => r()));
	}
});

function setup(token: string | null, mcpJson: Record<string, unknown> = { mcpServers: {} }) {
	const tokenFile = join(dir, `token-${Math.random().toString(36).slice(2)}`);
	if (token !== null) writeFileSync(tokenFile, `${token}\n`);
	const path = join(dir, `mcp-${Math.random().toString(36).slice(2)}.json`);
	writeFileSync(path, JSON.stringify(mcpJson));
	const registry = createRegistry();
	const mcp = new McpManager(registry, path, "http://127.0.0.1:9", "t".repeat(48), [], { url, tokenFile, hosts: HOSTS });
	return { registry, mcp, tokenFile, path };
}

test("portal connects with the token file; each host gets ssh-<host> with remote_exec, and calls reach the server with that host", async () => {
	const { registry, mcp } = setup(validToken);
	assert.deepEqual(await mcp.start(), []);
	const status = mcp.list().find((s) => s.name === "portal")!;
	assert.equal(status.state, "ready", status.error);
	assert.equal(status.kind, "http");
	assert.equal(status.toolCount, 1);
	const ssh = mcp.list().find((s) => s.name === "ssh-lab")!;
	assert.equal(ssh.kind, "ssh");
	assert.equal(ssh.state, "ready", ssh.error);
	assert.ok(toolNames(registry).includes("mcp__ssh-lab__remote_exec"));
	const tool = registry.snapshot().tools().find((x) => x.tool.name === "mcp__ssh-lab__remote_exec")!.tool as any;
	assert.equal("host" in (tool.parameters?.properties ?? {}), false, "the model must not choose the host");
	const result = await tool.execute({ command: "whoami" }, {} as any);
	assert.equal(result.isError, false);
	assert.match(JSON.stringify(result.output), /ran whoami on lab/);
	assert.ok(authSeen.includes(`Bearer ${validToken}`));
	await mcp.stopAll();
});

test("a wrong token is recorded as an error and installs no tools", async () => {
	const { registry, mcp } = setup("x".repeat(48));
	await mcp.start();
	const status = mcp.list().find((s) => s.name === "portal")!;
	assert.equal(status.state, "error");
	assert.ok(status.error, "error text is kept");
	assert.equal(toolNames(registry).some((n) => n.startsWith("mcp__portal__")), false);
	await mcp.stopAll();
});

test("a missing or empty token file is recorded as an error, not thrown", async () => {
	const missing = setup(null);
	await missing.mcp.start();
	assert.equal(missing.mcp.list().find((s) => s.name === "portal")!.state, "error");
	await missing.mcp.stopAll();
	const empty = setup("   ");
	await empty.mcp.start();
	const status = empty.mcp.list().find((s) => s.name === "portal")!;
	assert.equal(status.state, "error");
	assert.match(status.error ?? "", /empty/);
	await empty.mcp.stopAll();
});

test("a rotated token works after reconnect, without restarting the app", async () => {
	const { mcp, tokenFile } = setup("y".repeat(48));
	await mcp.start();
	assert.equal(mcp.list().find((s) => s.name === "portal")!.state, "error");
	writeFileSync(tokenFile, validToken);
	assert.equal(await mcp.reconnect("portal"), undefined);
	assert.equal(mcp.list().find((s) => s.name === "portal")!.state, "ready");
	await mcp.stopAll();
});

test("mcp.json cannot use the name portal while the portal is configured", async () => {
	const { mcp, path } = setup(validToken, { mcpServers: { portal: { url } } });
	const errors = await mcp.start();
	assert.equal(errors.length, 1);
	assert.match(errors[0], /"portal" is a built-in server name/);
	const adds = await mcp.add("portal", { url });
	assert.match(adds ?? "", /built-in server name/);
	assert.match((await mcp.remove("portal")) ?? "", /cannot be removed/);
	assert.equal(mcp.list().filter((s) => s.name === "portal").length, 1);
	assert.equal(mcp.list().find((s) => s.name === "portal")!.kind, "http");
	void path;
	await mcp.stopAll();
});

test("without a portal config, an mcp.json entry named portal is an ordinary server", async () => {
	const path = join(dir, "plain.json");
	writeFileSync(path, JSON.stringify({ mcpServers: { portal: { url: "http://127.0.0.1:9/mcp" } } }));
	const mcp = new McpManager(createRegistry(), path, "http://127.0.0.1:9", "t".repeat(48));
	assert.deepEqual(await mcp.start(), []);
	assert.equal(mcp.list().find((s) => s.name === "portal")!.state, "error");
	await mcp.stopAll();
});

test("portal exposes only the allowlisted remote_exec, and only under ssh-<host> (local_exec and hosts are never installed)", async () => {
	const { registry, mcp } = setup(validToken);
	await mcp.start();
	try {
		assert.deepEqual(toolNames(registry).filter((n) => n.startsWith("mcp__portal__")), []);
		const names = toolNames(registry).filter((n) => n.startsWith("mcp__ssh-"));
		assert.deepEqual(names, ["mcp__ssh-lab__remote_exec"]);
	} finally {
		await mcp.stopAll();
	}
});
