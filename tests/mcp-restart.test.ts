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
		startGate: null as Promise<void> | null,
		startRelease: null as (() => void) | null,
		startArgs: [] as unknown[][],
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
				state.startArgs.push(Array.isArray(msg.args) ? msg.args : []);
				if (state.startGate) await state.startGate;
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
	return { url, close: () => { state.startRelease?.(); return new Promise<void>((r) => server.close(() => r())); } };
}

function registryTool(registry: ReturnType<typeof createRegistry>, name: string): any {
	const tool = registry.snapshot().tools().find((x) => x.tool.name === name)?.tool as any;
	assert.ok(tool, "tool " + name + " installed");
	return tool;
}

async function waitFor(cond: () => boolean, label: string): Promise<void> {
	for (let i = 0; i < 200; i++) {
		if (cond()) return;
		await new Promise((r) => setTimeout(r, 5));
	}
	assert.fail("timed out waiting for " + label);
}

// Holds the next runner /start reply until release() is called, so a remove/add/stopAll can
// land while a restart's start is genuinely in flight (deterministic, no fixed sleeps). The
// release is also stored on the state so the fake's close() unblocks a held start on failure
// paths — a failed waitFor then fails fast instead of hanging the suite inside finally.
function holdStart(state: ReturnType<typeof fakeState>): () => void {
	let release!: () => void;
	state.startGate = new Promise<void>((r) => { release = r; });
	state.startRelease = release;
	return release;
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

// MCP-RESTART: remove/add/stopAll landing while a lazy restart's runner start is in flight
// must not leave an orphan extension installed (or a runner process) for the gone/replaced
// server. The held start settles only after the entry point has joined it, so these pin the
// settled end state rather than a timing window. Pre-fix, the held start installed an orphan
// extension and left the runner instance running after remove/stopAll returned.
test("remove() during an in-flight restart installs no orphan and stops the runner instance", async () => {
	const state = fakeState([{ name: "ping", description: "ping", inputSchema: { type: "object", properties: {} } }]);
	const fake = await startFakeRunner(state);
	const dir = mkdtempSync(join(tmpdir(), "mcp-restart-remove-mid-"));
	const path = join(dir, "mcp.json");
	writeFileSync(path, JSON.stringify({ mcpServers: { localfix: { command: "node", args: ["x.js"] } } }));
	const registry = createRegistry();
	const mcp = new McpManager(registry, path, fake.url, "t".repeat(48));
	try {
		assert.deepEqual(await mcp.start(), []);
		assert.equal(state.starts, 1);
		const tool = registryTool(registry, "mcp__localfix__ping");
		state.running = false;
		const release = holdStart(state);
		const inflight = tool.execute({}, {} as any); // triggers the lazy restart; its start is held
		await waitFor(() => state.starts === 2, "held restart start");
		const removing = mcp.remove("localfix");
		release();
		assert.equal(await removing, undefined);
		// Settles either way: the by-name retry may succeed before the removal stop lands, or
		// surface the original error once the server is gone. The end state below is the pin.
		await inflight;
		assert.equal(state.starts, 2, "boot + held restart only, no resurrection start");
		assert.equal(mcp.list().find((s) => s.name === "localfix"), undefined, "no live entry after remove");
		assert.equal(registry.snapshot().tools().find((x) => x.tool.name === "mcp__localfix__ping"), undefined, "no orphan extension installed");
		assert.equal(state.running, false, "runner instance stopped after remove");
		assert.ok(state.stops >= 2, "stops=" + state.stops);
	} finally { await fake.close(); }
});

test("add() (replace) during an in-flight restart installs exactly the new generation", async () => {
	const state = fakeState([{ name: "ping", description: "ping", inputSchema: { type: "object", properties: {} } }]);
	const fake = await startFakeRunner(state);
	const dir = mkdtempSync(join(tmpdir(), "mcp-restart-add-mid-"));
	const path = join(dir, "mcp.json");
	writeFileSync(path, JSON.stringify({ mcpServers: { localfix: { command: "node", args: ["x.js"] } } }));
	const registry = createRegistry();
	const mcp = new McpManager(registry, path, fake.url, "t".repeat(48));
	try {
		assert.deepEqual(await mcp.start(), []);
		assert.equal(state.starts, 1);
		const tool = registryTool(registry, "mcp__localfix__ping");
		state.running = false;
		const release = holdStart(state);
		const inflight = tool.execute({}, {} as any); // triggers the lazy restart (old config); its start is held
		await waitFor(() => state.starts === 2, "held restart start");
		const adding = mcp.add("localfix", { command: "node", args: ["y.js"] }, true);
		release();
		assert.equal(await adding, undefined);
		await inflight;
		assert.equal(state.starts, 3, "boot + held restart + replacement start");
		assert.deepEqual(state.startArgs[1], ["x.js"], "held restart kept the old config");
		assert.deepEqual(state.startArgs[2], ["y.js"], "replacement start uses the new config");
		const status = mcp.list().find((s) => s.name === "localfix");
		assert.equal(status?.state, "ready");
		assert.equal(status?.toolCount, 1);
		const installed = registry.snapshot().tools().filter((x) => x.tool.name === "mcp__localfix__ping");
		assert.equal(installed.length, 1, "exactly one generation's tools are installed");
		const result = await registryTool(registry, "mcp__localfix__ping").execute({}, {} as any);
		assert.equal(result.isError, false, resultText(result));
		assert.match(resultText(result), /ok:ping/);
		assert.equal(state.running, true);
	} finally { await fake.close(); }
});

test("stopAll() during an in-flight restart leaves nothing installed, ready or running", async () => {
	const h = await setupWeb();
	try {
		h.state.running = false;
		const release = holdStart(h.state);
		const inflight = h.tool.execute({ query: "x" }, {} as any); // triggers the lazy restart; its start is held
		await waitFor(() => h.state.starts === 2, "held restart start");
		const stopping = h.mcp.stopAll();
		release();
		await stopping;
		await inflight;
		assert.equal(h.state.starts, 2, "boot + held restart only");
		assert.equal(h.mcp.list().length, 0, "stopAll leaves no live servers");
		assert.equal(h.registry.snapshot().tools().find((x) => x.tool.name === "mcp__web__web_search"), undefined, "no orphan extension for the restarted builtin");
		assert.equal(h.state.running, false, "runner instance stopped");
	} finally { await h.fake.close(); }
});

// The boot path calls startOne directly (it never enters `restarts`), so remove() during
// start() cannot join it — the identity guard is the only thing preventing an orphan install.
// Hold the boot start, remove, then release: the generation must be discarded (never
// installed) and its runner instance stopped by discardSuperseded. The MCP-RESTART tests
// above all exercise the join path; this one pins the guard branch itself.
test("remove() during the boot start discards the generation instead of installing it", async () => {
	const state = fakeState([{ name: "ping", description: "ping", inputSchema: { type: "object", properties: {} } }]);
	const fake = await startFakeRunner(state);
	const dir = mkdtempSync(join(tmpdir(), "mcp-restart-boot-discard-"));
	const path = join(dir, "mcp.json");
	writeFileSync(path, JSON.stringify({ mcpServers: { localfix: { command: "node", args: ["x.js"] } } }));
	const registry = createRegistry();
	const mcp = new McpManager(registry, path, fake.url, "t".repeat(48));
	try {
		const release = holdStart(state);
		const booting = mcp.start(); // direct startOne, held in the runner start reply
		await waitFor(() => state.starts === 1, "held boot start");
		assert.equal(await mcp.remove("localfix"), undefined);
		release();
		assert.deepEqual(await booting, []);
		assert.equal(state.starts, 1, "boot start only");
		assert.equal(mcp.list().find((s) => s.name === "localfix"), undefined, "no live entry after remove");
		assert.equal(registry.snapshot().tools().find((x) => x.tool.name === "mcp__localfix__ping"), undefined, "discarded generation never installs");
		assert.equal(state.stops, 2, "remove stopOne + discardSuperseded stop");
		assert.equal(state.running, false, "runner instance stopped by the discard");
	} finally { await fake.close(); }
});

// joinRestart is bounded: a wedged in-flight start (e.g. an HTTP connect stuck on a path with
// no library timer) must not hang stopAll/remove/add forever. The pending promise injected
// here never settles; with a 60ms bound stopAll proceeds to stopOne and completes. (Injected
// through the private fields because a real wedged connect cannot be timed deterministically.)
test("a wedged in-flight start cannot hang stopAll (joinRestart bound)", async () => {
	const state = fakeState(WEB_TOOLS);
	const fake = await startFakeRunner(state);
	const dir = mkdtempSync(join(tmpdir(), "mcp-restart-join-bound-"));
	const registry = createRegistry();
	const mcp = new McpManager(registry, join(dir, "mcp.json"), fake.url, "t".repeat(48), [webSearchServer()]);
	try {
		assert.deepEqual(await mcp.start(), []);
		registryTool(registry, "mcp__web__web_search"); // installed pre-condition
		(mcp as any).joinTimeoutMs = 60;
		(mcp as any).restarts.set("web", new Promise<void>(() => {})); // never settles
		const t0 = Date.now();
		await mcp.stopAll();
		assert.ok(Date.now() - t0 < 5_000, "stopAll bounded by the join timeout, not the wedged start");
		assert.equal(mcp.list().length, 0, "stopAll still stops the live server");
		assert.equal(registry.snapshot().tools().find((x) => x.tool.name === "mcp__web__web_search"), undefined, "tools uninstalled");
	} finally { await fake.close(); }
});

// MCP-KEEP: while a server restarts, its already-installed tools stay listed (same names,
// descriptions and order) so other chats preparing a request keep their prompt and cache;
// a restart that then fails must remove them again (catch-path uninstall by name).
const toolSigs = (registry: ReturnType<typeof createRegistry>) => registry.snapshot().tools().map((x) => ({ name: x.tool.name, description: x.tool.description }));

test("MCP-KEEP: builtin tools stay listed during a gated restart, two calls during it succeed", async () => {
	const h = await setupWeb();
	try {
		const before = toolSigs(h.registry);
		assert.ok(before.some((t) => t.name === "mcp__web__web_search"), "precondition: web tool listed");
		h.state.running = false;
		const release = holdStart(h.state);
		const first = h.tool.execute({ query: "x" }, {} as any);
		const second = h.tool.execute({ query: "y" }, {} as any);
		await waitFor(() => h.state.starts === 2, "held restart start");
		assert.deepEqual(toolSigs(h.registry), before, "tools stay listed unchanged during the restart");
		release();
		const results = await Promise.all([first, second]);
		for (const r of results) assert.equal(r.isError, false, resultText(r));
		assert.deepEqual(toolSigs(h.registry), before, "tools unchanged after the restart");
		assert.equal(h.state.starts, 2, "boot + one coalesced restart for both calls");
	} finally { await h.fake.close(); }
});

test("MCP-KEEP: a failed builtin restart removes the kept tools", async () => {
	const h = await setupWeb();
	try {
		h.state.running = false;
		const release = holdStart(h.state);
		const inflight = h.tool.execute({ query: "x" }, {} as any);
		await waitFor(() => h.state.starts === 2, "held restart start");
		assert.ok(toolSigs(h.registry).some((t) => t.name === "mcp__web__web_search"), "tools still listed while the doomed restart is held");
		h.state.failStarts = true;
		release();
		const result = await inflight;
		assert.equal(result.isError, true);
		assert.match(resultText(result), /server is not running/);
		assert.equal(h.mcp.list().find((s) => s.name === "web")?.state, "error");
		assert.equal(toolSigs(h.registry).find((t) => t.name === "mcp__web__web_search"), undefined, "failed restart leaves no tools listed");
	} finally { await h.fake.close(); }
});

test("MCP-KEEP: the next call after a failed restart recovers and relists the tools", async () => {
	const h = await setupWeb();
	try {
		h.state.running = false;
		h.state.failStarts = true;
		const failed = await h.tool.execute({ query: "x" }, {} as any);
		assert.equal(failed.isError, true);
		assert.equal(toolSigs(h.registry).find((t) => t.name === "mcp__web__web_search"), undefined, "failed restart leaves no tools listed");
		h.state.failStarts = false;
		const recovered = await h.tool.execute({ query: "y" }, {} as any);
		assert.equal(recovered.isError, false, resultText(recovered));
		assert.match(resultText(recovered), /ok:web_search/);
		assert.ok(toolSigs(h.registry).some((t) => t.name === "mcp__web__web_search"), "tools relisted after recovery");
		assert.equal(h.state.starts, 3, "boot + failed restart + recovery restart");
	} finally { await h.fake.close(); }
});

test("MCP-KEEP: mcp.json stdio tools stay listed during a gated restart (startOne path)", async () => {
	const state = fakeState([{ name: "ping", description: "ping", inputSchema: { type: "object", properties: {} } }]);
	const fake = await startFakeRunner(state);
	const dir = mkdtempSync(join(tmpdir(), "mcp-keep-stdio-"));
	const path = join(dir, "mcp.json");
	writeFileSync(path, JSON.stringify({ mcpServers: { localfix: { command: "node", args: ["x.js"] } } }));
	const registry = createRegistry();
	const mcp = new McpManager(registry, path, fake.url, "t".repeat(48));
	try {
		assert.deepEqual(await mcp.start(), []);
		assert.equal(state.starts, 1);
		const before = toolSigs(registry);
		const tool = registryTool(registry, "mcp__localfix__ping");
		state.running = false;
		const release = holdStart(state);
		const inflight = tool.execute({}, {} as any);
		await waitFor(() => state.starts === 2, "held restart start");
		assert.deepEqual(toolSigs(registry), before, "tools stay listed unchanged during the restart");
		release();
		const result = await inflight;
		assert.equal(result.isError, false, resultText(result));
		assert.match(resultText(result), /ok:ping/);
		assert.deepEqual(toolSigs(registry), before, "tools unchanged after the restart");
		assert.equal(state.starts, 2, "boot + one restart");
	} finally { await fake.close(); }
});

test("MCP-KEEP: a failed stdio restart removes the kept tools (startOne catch)", async () => {
	const state = fakeState([{ name: "ping", description: "ping", inputSchema: { type: "object", properties: {} } }]);
	const fake = await startFakeRunner(state);
	const dir = mkdtempSync(join(tmpdir(), "mcp-keep-stdio-fail-"));
	const path = join(dir, "mcp.json");
	writeFileSync(path, JSON.stringify({ mcpServers: { localfix: { command: "node", args: ["x.js"] } } }));
	const registry = createRegistry();
	const mcp = new McpManager(registry, path, fake.url, "t".repeat(48));
	try {
		assert.deepEqual(await mcp.start(), []);
		const tool = registryTool(registry, "mcp__localfix__ping");
		state.running = false;
		const release = holdStart(state);
		const inflight = tool.execute({}, {} as any);
		await waitFor(() => state.starts === 2, "held restart start");
		assert.ok(toolSigs(registry).some((t) => t.name === "mcp__localfix__ping"), "tools still listed while the doomed restart is held");
		state.failStarts = true;
		release();
		const result = await inflight;
		assert.equal(result.isError, true);
		assert.match(resultText(result), /server is not running/);
		assert.equal(mcp.list().find((s) => s.name === "localfix")?.state, "error");
		assert.equal(toolSigs(registry).find((t) => t.name === "mcp__localfix__ping"), undefined, "failed restart leaves no tools listed");
	} finally { await fake.close(); }
});

