// WS1: a runner stdio MCP server idle-stopped by the runner (120s, runner/mcp.ts) must be
// restarted lazily on the next call instead of failing every chat with "server is not running"
// until a manual reconnect. Fake-runner pattern from tests/android.test.ts: an in-process HTTP
// server answers /v1/mcp/start|call|stop, with a running flag the test flips to simulate the
// idle stop. Acceptance (i)-(viii) from PLAN card WS1, plus the D4 scope pin (mcp.json stdio).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRegistry } from "@earendil-works/pi-durable";
import { McpManager } from "../src/integrations/mcp.ts";
import { webSearchServer } from "../src/integrations/web-search.ts";

type FakeTool = { name: string; description: string; inputSchema: unknown };

function fakeState(tools: FakeTool[]) {
	return {
		starts: 0,
		calls: 0,
		stops: 0,
		running: false,
		stayStopped: false,
		failStarts: false,
		callError: undefined as string | undefined,
		toolError: false,
		startDelayMs: 0,
		tools,
	};
}

const WEB_TOOLS: FakeTool[] = [{ name: "web_search", description: "search", inputSchema: { type: "object", properties: { query: { type: "string" } } } }];

async function startFakeRunner(state: ReturnType<typeof fakeState>): Promise<{ url: string; close: () => Promise<void> }> {
	const server: Server = createServer((req, res) => {
		let body = "";
		req.on("data", (c) => (body += c));
		req.on("end", async () => {
			let msg: any = {};
			try { msg = JSON.parse(body || "{}"); } catch {}
			const send = (payload: unknown) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(payload)); };
			if (req.url?.endsWith("/v1/mcp/start")) {
				state.starts++;
				if (state.startDelayMs) await new Promise((r) => setTimeout(r, state.startDelayMs));
				if (state.failStarts) return send({ ok: false, error: { message: "start boom" } });
				if (!state.stayStopped) state.running = true;
				return send({ ok: true, tools: state.tools });
			}
			if (req.url?.endsWith("/v1/mcp/call")) {
				state.calls++;
				if (!state.running) return send({ ok: false, error: { message: "server is not running" } });
				if (state.callError) return send({ ok: false, error: { message: state.callError } });
				if (state.toolError) return send({ ok: true, content: [{ type: "text", text: "tool failed" }], isError: true });
				return send({ ok: true, content: [{ type: "text", text: "ok:" + String(msg.tool) }], isError: false });
			}
			if (req.url?.endsWith("/v1/mcp/stop")) { state.stops++; state.running = false; return send({ ok: true }); }
			return send({ ok: true });
		});
	});
	await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
	const url = "http://127.0.0.1:" + String((server.address() as { port: number }).port);
	return { url, close: () => new Promise<void>((r) => server.close(() => r())) };
}

function registryTool(registry: ReturnType<typeof createRegistry>, name: string): any {
	const tool = registry.snapshot().tools().find((x) => x.tool.name === name)?.tool as any;
	assert.ok(tool, "tool " + name + " installed");
	return tool;
}

const resultText = (r: any) => JSON.stringify(r?.output ?? r);

async function setupWeb(state = fakeState(WEB_TOOLS)) {
	const fake = await startFakeRunner(state);
	const dir = mkdtempSync(join(tmpdir(), "mcp-restart-"));
	const registry = createRegistry();
	const mcp = new McpManager(registry, join(dir, "mcp.json"), fake.url, "t".repeat(48), [webSearchServer()]);
	const errors = await mcp.start();
	assert.deepEqual(errors, []);
	assert.equal(state.starts, 1, "boot start x1");
	assert.equal(mcp.list().find((s) => s.name === "web")?.state, "ready");
	return { state, fake, registry, mcp, tool: registryTool(registry, "mcp__web__web_search") };
}

test("(i)+(vii) first call after an idle stop restarts once and retries once, then list() is ready", async () => {
	const h = await setupWeb();
	try {
		h.state.running = false;
		const result = await h.tool.execute({ query: "pi durable" }, {} as any);
		assert.equal(result.isError, false, resultText(result));
		assert.match(resultText(result), /ok:web_search/);
		assert.equal(h.state.starts, 2, "boot start + one restart");
		assert.equal(h.state.calls, 2, "failed attempt + one by-name retry");
		const status = h.mcp.list().find((s) => s.name === "web");
		assert.equal(status?.state, "ready");
		assert.equal(status?.toolCount, 1);
	} finally { await h.fake.close(); }
});

test("a second idle stop on the same snapshot tool object restarts again (restart is not one-shot per tool)", async () => {
	const h = await setupWeb();
	try {
		h.state.running = false;
		const first = await h.tool.execute({ query: "one" }, {} as any);
		assert.equal(first.isError, false, resultText(first));
		assert.equal(h.state.starts, 2);
		h.state.running = false;
		const second = await h.tool.execute({ query: "two" }, {} as any);
		assert.equal(second.isError, false, resultText(second));
		assert.match(resultText(second), /ok:web_search/);
		assert.equal(h.state.starts, 3, "boot + one restart per idle stop");
		assert.equal(h.state.calls, 4, "two failed attempts + two retries");
	} finally { await h.fake.close(); }
});

test("(ii) persistent not-running: exactly one restart and one retry, original error surfaces, no loop", async () => {
	const h = await setupWeb();
	try {
		h.state.running = false;
		h.state.stayStopped = true;
		const result = await h.tool.execute({ query: "x" }, {} as any);
		assert.equal(result.isError, true);
		assert.match(resultText(result), /server is not running/);
		assert.equal(h.state.starts, 2);
		assert.equal(h.state.calls, 2);
	} finally { await h.fake.close(); }
});

test("(iii) other thrown errors and isError tool results trigger no restart", async () => {
	const h = await setupWeb();
	try {
		h.state.callError = "kaboom";
		const thrown = await h.tool.execute({ query: "x" }, {} as any);
		assert.equal(thrown.isError, true);
		assert.match(resultText(thrown), /kaboom/);
		assert.equal(h.state.starts, 1, "no restart for a different error");
		assert.equal(h.state.calls, 1);
		h.state.callError = undefined;
		h.state.toolError = true;
		const toolErr = await h.tool.execute({ query: "x" }, {} as any);
		assert.equal(toolErr.isError, true);
		assert.match(resultText(toolErr), /tool failed/);
		assert.equal(h.state.starts, 1, "no restart for an isError result");
		assert.equal(h.state.calls, 2);
	} finally { await h.fake.close(); }
});

test("(iv) restart failure: original error returned, no retry call, status error", async () => {
	const h = await setupWeb();
	try {
		h.state.running = false;
		h.state.failStarts = true;
		const result = await h.tool.execute({ query: "x" }, {} as any);
		assert.equal(result.isError, true);
		assert.match(resultText(result), /server is not running/);
		assert.equal(h.state.starts, 2, "boot + the one failed restart");
		assert.equal(h.state.calls, 1, "no retry call after a failed restart");
		const status = h.mcp.list().find((s) => s.name === "web");
		assert.equal(status?.state, "error");
		assert.equal(status?.error, "start boom");
	} finally { await h.fake.close(); }
});

test("(v) tool absent after restart: original error, no retry, no crash or loop", async () => {
	const h = await setupWeb();
	try {
		h.state.running = false;
		h.state.tools = [];
		const result = await h.tool.execute({ query: "x" }, {} as any);
		assert.equal(result.isError, true);
		assert.match(resultText(result), /server is not running/);
		assert.equal(h.state.starts, 2);
		assert.equal(h.state.calls, 1, "no retry when the fresh instance lacks the tool");
		assert.equal(h.mcp.list().find((s) => s.name === "web")?.toolCount, 0);
	} finally { await h.fake.close(); }
});

test("(vi) concurrent calls while stopped coalesce into a single restart", async () => {
	const h = await setupWeb();
	try {
		h.state.running = false;
		h.state.startDelayMs = 75;
		const results = await Promise.all([1, 2, 3].map(() => h.tool.execute({ query: "x" }, {} as any)));
		for (const r of results) assert.equal(r.isError, false, resultText(r));
		assert.equal(h.state.starts, 2, "boot + one coalesced restart for all three");
		assert.ok(h.state.calls >= 4 && h.state.calls <= 6, "calls=" + h.state.calls);
	} finally { await h.fake.close(); }
});

test("D4 scope: an mcp.json stdio server idle-stopped in the runner restarts and retries the same way", async () => {
	const state = fakeState([{ name: "ping", description: "ping", inputSchema: { type: "object", properties: {} } }]);
	const fake = await startFakeRunner(state);
	const dir = mkdtempSync(join(tmpdir(), "mcp-restart-stdio-"));
	const path = join(dir, "mcp.json");
	writeFileSync(path, JSON.stringify({ mcpServers: { localfix: { command: "node", args: ["x.js"] } } }));
	const registry = createRegistry();
	const mcp = new McpManager(registry, path, fake.url, "t".repeat(48));
	try {
		assert.deepEqual(await mcp.start(), []);
		assert.equal(state.starts, 1);
		const tool = registryTool(registry, "mcp__localfix__ping");
		state.running = false;
		const result = await tool.execute({}, {} as any);
		assert.equal(result.isError, false, resultText(result));
		assert.match(resultText(result), /ok:ping/);
		assert.equal(state.starts, 2);
		assert.equal(state.calls, 2);
	} finally { await fake.close(); }
});

test("a removed stdio server is not resurrected by a stale snapshot tool", async () => {
	const state = fakeState([{ name: "ping", description: "ping", inputSchema: { type: "object", properties: {} } }]);
	const fake = await startFakeRunner(state);
	const dir = mkdtempSync(join(tmpdir(), "mcp-restart-removed-"));
	const path = join(dir, "mcp.json");
	writeFileSync(path, JSON.stringify({ mcpServers: { localfix: { command: "node", args: ["x.js"] } } }));
	const registry = createRegistry();
	const mcp = new McpManager(registry, path, fake.url, "t".repeat(48));
	try {
		assert.deepEqual(await mcp.start(), []);
		const tool = registryTool(registry, "mcp__localfix__ping");
		assert.equal(await mcp.remove("localfix"), undefined);
		const result = await tool.execute({}, {} as any);
		assert.equal(result.isError, true);
		assert.match(resultText(result), /server is not running/);
		assert.equal(state.starts, 1, "no restart may resurrect a removed server");
		assert.equal(state.calls, 1);
	} finally { await fake.close(); }
});

test("(viii) an HTTP server tool raising exactly 'server is not running' triggers no runner start", async () => {
	const httpServer: Server = createServer((req, res) => {
		let body = "";
		req.on("data", (c) => (body += c));
		req.on("end", () => {
			const msg = JSON.parse(body || "{}");
			if (msg.id === undefined) { res.writeHead(202).end(); return; }
			const send = (result: unknown) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result })); };
			if (msg.method === "initialize") return send({ protocolVersion: msg.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "http-fixture", version: "1.0.0" } });
			if (msg.method === "tools/list") return send({ tools: [{ name: "shout", description: "s", inputSchema: { type: "object", properties: { text: { type: "string" } } } }] });
			if (msg.method === "tools/call") {
				res.writeHead(200, { "content-type": "application/json" });
				res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, error: { code: -32000, message: "server is not running" } }));
				return;
			}
			res.writeHead(200, { "content-type": "application/json" });
			res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "no" } }));
		});
	});
	await new Promise<void>((r) => httpServer.listen(0, "127.0.0.1", () => r()));
	const httpUrl = "http://127.0.0.1:" + String((httpServer.address() as { port: number }).port) + "/mcp";
	const state = fakeState(WEB_TOOLS);
	const fake = await startFakeRunner(state);
	const dir = mkdtempSync(join(tmpdir(), "mcp-restart-http-"));
	const path = join(dir, "mcp.json");
	writeFileSync(path, JSON.stringify({ mcpServers: { fixture: { url: httpUrl } } }));
	const registry = createRegistry();
	const mcp = new McpManager(registry, path, fake.url, "t".repeat(48));
	try {
		assert.deepEqual(await mcp.start(), []);
		const tool = registryTool(registry, "mcp__fixture__shout");
		const result = await tool.execute({ text: "hi" }, {} as any);
		assert.equal(result.isError, true);
		assert.match(resultText(result), /server is not running/);
		assert.equal(state.starts, 0, "HTTP branch must never start a runner server");
		assert.equal(state.calls, 0);
	} finally { await fake.close(); await new Promise<void>((r) => httpServer.close(() => r())); }
});
