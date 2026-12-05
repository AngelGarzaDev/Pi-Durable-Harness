// Per-host SSH servers. Checks: each portal host becomes an ssh-<host> server with one tool, hosts that leave the
// list are removed, new hosts appear on refresh, ssh-<host> cannot be removed through mcp.json, a long host name is
// refused, and the per-folder enabledMcp allowlist decides which servers are on.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRegistry } from "@earendil-works/pi-durable";
import { McpManager } from "../src/mcp.ts";
import { mcpDisabledFor } from "../src/workspace-config.ts";

const TOOLS = [
	{ name: "remote_exec", description: "Run a command", inputSchema: { type: "object", properties: { host: { type: "string" }, command: { type: "string" } }, required: ["host", "command"] } },
];
const TOKEN = "s".repeat(48);
let server: Server;
let url = "";
let dir = "";
const calls: { host: string; command: string }[] = [];
const toolNames = (r: ReturnType<typeof createRegistry>) => r.snapshot().tools().map((x) => x.tool.name);

before(async () => {
	dir = mkdtempSync(join(tmpdir(), "ssh-hosts-"));
	server = createServer((req, res) => {
		let body = "";
		req.on("data", (c) => (body += c));
		req.on("end", () => {
			if (req.headers.authorization !== `Bearer ${TOKEN}`) { res.writeHead(401).end("unauthorized"); return; }
			const msg = JSON.parse(body || "{}");
			if (msg.id === undefined) { res.writeHead(202).end(); return; }
			const send = (result: unknown) => {
				res.writeHead(200, { "content-type": "application/json" });
				res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }));
			};
			if (msg.method === "initialize") return send({ protocolVersion: msg.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "portal-fixture", version: "1.0.0" } });
			if (msg.method === "tools/list") return send({ tools: TOOLS });
			if (msg.method === "tools/call") {
				calls.push({ host: msg.params.arguments.host, command: msg.params.arguments.command });
				return send({ content: [{ type: "text", text: "ok" }], isError: false });
			}
			res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "no" } }));
		});
	});
	await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
	url = `http://127.0.0.1:${(server.address() as { port: number }).port}/mcp`;
});

after(() => server?.close());

function setup(hosts: () => Promise<string[]>) {
	const tokenFile = join(dir, `token-${Math.random().toString(36).slice(2)}`);
	writeFileSync(tokenFile, `${TOKEN}\n`);
	const path = join(dir, `mcp-${Math.random().toString(36).slice(2)}.json`);
	writeFileSync(path, JSON.stringify({ mcpServers: {} }));
	const registry = createRegistry();
	const mcp = new McpManager(registry, path, "http://127.0.0.1:9", "t".repeat(48), [], { url, tokenFile, hosts });
	let changes = 0;
	mcp.onChange = () => changes++;
	return { registry, mcp, changes: () => changes };
}

test("each portal host becomes an ssh-<host> server, and only the host list decides which exist", async () => {
	let hosts = ["lab", "db"];
	const { registry, mcp } = setup(async () => hosts);
	await mcp.start();
	try {
		const names = mcp.list().map((s) => s.name).sort();
		assert.deepEqual(names, ["portal", "ssh-db", "ssh-lab"]);
		assert.deepEqual(toolNames(registry).filter((n) => n.startsWith("mcp__ssh-")).sort(), ["mcp__ssh-db__remote_exec", "mcp__ssh-lab__remote_exec"]);

		// A host leaves the portal's list: its server goes, the other stays.
		hosts = ["db"];
		await mcp.refreshHosts();
		assert.deepEqual(mcp.list().map((s) => s.name).sort(), ["portal", "ssh-db"]);
		assert.deepEqual(toolNames(registry).filter((n) => n.startsWith("mcp__ssh-")), ["mcp__ssh-db__remote_exec"]);

		// A new host appears on refresh.
		hosts = ["db", "web"];
		await mcp.refreshHosts();
		assert.ok(mcp.list().some((s) => s.name === "ssh-web" && s.state === "ready"));
	} finally {
		await mcp.stopAll();
	}
});

test("a host's server runs commands on that host only, and the model cannot choose another", async () => {
	const { registry, mcp } = setup(async () => ["lab"]);
	await mcp.start();
	try {
		const tool = registry.snapshot().tools().find((x) => x.tool.name === "mcp__ssh-lab__remote_exec")!.tool as any;
		assert.deepEqual(Object.keys(tool.parameters.properties), ["command"]);
		assert.deepEqual(tool.parameters.required, ["command"]);
		const before = calls.length;
		await tool.execute({ command: "uptime", host: "db" }, {} as any);
		assert.equal(calls.length, before + 1);
		assert.equal(calls.at(-1)!.host, "lab", "the host argument is fixed to the server's host");
	} finally {
		await mcp.stopAll();
	}
});

test("ssh-<host> names cannot be removed through mcp.json, and the host list is the only way to drop them", async () => {
	const { mcp } = setup(async () => ["lab"]);
	await mcp.start();
	try {
		const message = await mcp.remove("ssh-lab");
		assert.match(message ?? "", /follows the portal's host list/);
		assert.ok(mcp.list().some((s) => s.name === "ssh-lab"));
		assert.match((await mcp.add("ssh-lab", { url })) ?? "", /built-in server name/);
	} finally {
		await mcp.stopAll();
	}
});

test("a host name too long for a model tool name is an error, not a broken tool", async () => {
	const longHost = "h".repeat(43);
	const { registry, mcp } = setup(async () => [longHost]);
	await mcp.start();
	try {
		const status = mcp.list().find((s) => s.name === `ssh-${longHost}`)!;
		assert.equal(status.state, "error");
		assert.match(status.error ?? "", /too long for a model tool name \(max 42 characters\)/);
		assert.equal(toolNames(registry).some((n) => n.includes(longHost)), false);
	} finally {
		await mcp.stopAll();
	}
});

test("while the portal host list cannot be read, the current ssh servers stay", async () => {
	let fail = false;
	const { mcp } = setup(async () => { if (fail) throw new Error("admin API down"); return ["lab"]; });
	await mcp.start();
	try {
		fail = true;
		await mcp.refreshHosts();
		assert.ok(mcp.list().some((s) => s.name === "ssh-lab"));
	} finally {
		await mcp.stopAll();
	}
});

test("enabledMcp is an allowlist: every server not listed is off; without it the legacy disabledMcp list applies", () => {
	const names = ["portal", "ssh-lab", "docs"];
	assert.deepEqual(mcpDisabledFor({ enabledMcp: [] }, names), names);
	assert.deepEqual(mcpDisabledFor({ enabledMcp: ["ssh-lab"] }, names), ["portal", "docs"]);
	assert.deepEqual(mcpDisabledFor({ disabledMcp: ["docs"] }, names), ["docs"]);
	assert.deepEqual(mcpDisabledFor({ enabledMcp: ["docs"], disabledMcp: ["docs"] }, names), ["portal", "ssh-lab"], "enabledMcp wins over disabledMcp");
	assert.deepEqual(mcpDisabledFor(undefined, names), []);
});
