// PLAN MK2: McpManager.testConnection is ephemeral — validates like add(), connects, lists tools,
// disconnects, persists nothing, installs nothing. Fake-runner pattern from tests/mcp-restart.test.ts
// (in-process HTTP server answering /v1/mcp/start|stop); HTTP branch uses an in-process Streamable
// HTTP MCP server like tests/mcp-http.test.ts. No network, no real programs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRegistry } from "@earendil-works/pi-durable";
import { McpManager } from "../src/integrations/mcp.ts";

const RUNNER_TOOLS = [{ name: "ping", description: "ping", inputSchema: { type: "object", properties: {} } }];

function fakeState() {
	return {
		starts: 0,
		stops: 0,
		failStarts: false,
		startBodies: [] as any[],
		stopBodies: [] as any[],
		tools: RUNNER_TOOLS,
	};
}

async function startFakeRunner(state: ReturnType<typeof fakeState>): Promise<{ url: string; close: () => Promise<void> }> {
	const server: Server = createServer((req, res) => {
		let body = "";
		req.on("data", (c) => (body += c));
		req.on("end", () => {
			let msg: any = {};
			try { msg = JSON.parse(body || "{}"); } catch {}
			const send = (payload: unknown) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(payload)); };
			if (req.url?.endsWith("/v1/mcp/start")) {
				state.starts++;
				state.startBodies.push(msg);
				if (state.failStarts) return send({ ok: false, error: { message: "start boom" } });
				return send({ ok: true, tools: state.tools });
			}
			if (req.url?.endsWith("/v1/mcp/stop")) { state.stops++; state.stopBodies.push(msg); return send({ ok: true }); }
			return send({ ok: true });
		});
	});
	await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
	const url = "http://127.0.0.1:" + String((server.address() as { port: number }).port);
	return { url, close: () => new Promise<void>((r) => server.close(() => r())) };
}

async function setup() {
	const state = fakeState();
	const fake = await startFakeRunner(state);
	const dir = mkdtempSync(join(tmpdir(), "mcp-test-"));
	const path = join(dir, "mcp.json");
	const before = JSON.stringify({ mcpServers: { existing: { command: "node" } } });
	writeFileSync(path, before);
	const registry = createRegistry();
	const mcp = new McpManager(registry, path, fake.url, "t".repeat(48));
	return { state, fake, path, before, registry, mcp };
}

function assertPersistedNothing(h: Awaited<ReturnType<typeof setup>>) {
	assert.equal(readFileSync(h.path, "utf8"), h.before, "mcp.json unchanged");
	assert.deepEqual(h.mcp.list(), [], "no live entries");
	assert.equal(h.registry.snapshot().tools().length, 0, "no tools installed");
}

test("testConnection stdio success: ephemeral runner name, env passed through, stopped under the same name", async () => {
	const h = await setup();
	try {
		const r = await h.mcp.testConnection("localfix", { command: "node", args: ["x.js"], env: { API_KEY: "k" } });
		assert.deepEqual(r, { ok: true, tools: ["ping"] });
		assert.equal(h.state.starts, 1);
		const startName = h.state.startBodies[0].name as string;
		assert.match(startName, /^__mcp_test_[0-9a-f-]{12}$/, "throwaway runner name, got " + startName);
		assert.notEqual(startName, "localfix");
		assert.equal(h.state.startBodies[0].command, "node");
		assert.deepEqual(h.state.startBodies[0].args, ["x.js"]);
		assert.equal(h.state.startBodies[0].env.API_KEY, "k", "env (the API-key seam) reaches the runner");
		assert.equal(h.state.stops, 1, "cleanup stop attempted exactly once");
		assert.equal(h.state.stopBodies[0].name, startName, "stopped under the ephemeral name");
		assertPersistedNothing(h);
	} finally { await h.fake.close(); }
});

test("testConnection stdio start failure: ok:false with the runner error, cleanup stop still attempted", async () => {
	const h = await setup();
	try {
		h.state.failStarts = true;
		const r = await h.mcp.testConnection("localfix", { command: "node", args: ["x.js"] });
		assert.equal(r.ok, false);
		if (!r.ok) assert.match(r.error, /start boom/);
		assert.equal(h.state.starts, 1);
		assert.equal(h.state.stops, 1, "finally cleanup ran despite the failed start");
		assert.equal(h.state.stopBodies[0].name, h.state.startBodies[0].name);
		assertPersistedNothing(h);
	} finally { await h.fake.close(); }
});

test("testConnection invalid configs are refused by checkServer and never reach the runner", async () => {
	const h = await setup();
	try {
		const both = await h.mcp.testConnection("localfix", { command: "node", url: "http://127.0.0.1:9/mcp" });
		assert.equal(both.ok, false);
		if (!both.ok) assert.match(both.error, /exactly one/);
		const badName = await h.mcp.testConnection("bad name!", { command: "node" });
		assert.equal(badName.ok, false);
		if (!badName.ok) assert.match(badName.error, /may use only/);
		const empty = await h.mcp.testConnection("localfix", {});
		assert.equal(empty.ok, false);
		if (!empty.ok) assert.match(empty.error, /exactly one/);
		assert.equal(h.state.starts, 0, "nothing was started");
		assert.equal(h.state.stops, 0);
		assertPersistedNothing(h);
	} finally { await h.fake.close(); }
});

test("testConnection http success: tools listed, Authorization header sent, runner untouched", async () => {
	const auths: string[] = [];
	const httpServer: Server = createServer((req, res) => {
		let body = "";
		req.on("data", (c) => (body += c));
		req.on("end", () => {
			auths.push(String(req.headers.authorization ?? ""));
			const msg = JSON.parse(body || "{}");
			if (msg.id === undefined) { res.writeHead(202).end(); return; }
			const send = (result: unknown) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result })); };
			if (msg.method === "initialize") return send({ protocolVersion: msg.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "http-fixture", version: "1.0.0" } });
			if (msg.method === "tools/list") return send({ tools: [{ name: "shout", description: "s", inputSchema: { type: "object", properties: { text: { type: "string" } } } }] });
			res.writeHead(200, { "content-type": "application/json" });
			res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "no" } }));
		});
	});
	await new Promise<void>((r) => httpServer.listen(0, "127.0.0.1", () => r()));
	const url = "http://127.0.0.1:" + String((httpServer.address() as { port: number }).port) + "/mcp";
	const h = await setup();
	try {
		const r = await h.mcp.testConnection("remote", { url, headers: { Authorization: "Bearer sekrit" } });
		assert.deepEqual(r, { ok: true, tools: ["shout"] });
		assert.ok(auths.includes("Bearer sekrit"), "Authorization header reached the server (saw: " + auths.join(" | ") + ")");
		assert.equal(h.state.starts, 0, "http branch never touches the runner");
		assertPersistedNothing(h);
	} finally {
		await h.fake.close();
		await new Promise<void>((r) => httpServer.close(() => r()));
	}
});

test("testConnection http failure: ok:false with a non-empty error, nothing persisted", async () => {
	const h = await setup();
	try {
		const r = await h.mcp.testConnection("remote", { url: "http://127.0.0.1:9/mcp", timeout: 1, headers: { Authorization: "Bearer sekrit" } });
		assert.equal(r.ok, false);
		if (!r.ok) assert.ok(r.error.length > 0, "error message present");
		assert.equal(r.error.includes("sekrit"), false, "error must not echo the typed key");
		assertPersistedNothing(h);
	} finally { await h.fake.close(); }
});
