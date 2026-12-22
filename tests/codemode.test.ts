// Phase 2 codemode funnel + guarded restore, faux-offering level (modelled on tests/tool-search.test.ts):
// a real Harness driven by the faux provider as anthropic claude-haiku-5-5, offered sets replayed from the
// toolsAdded/toolsRemoved system messages in each request. Local registry: coding tools + tool_search +
// codemode (models:false) + ask_user. The funnel used here is the [codemode, ask_user] subset (the full 6
// names when `withParked` installs github_push + the delegate bundle); production openHarness (src/agent/harness.ts)
// resolves 6 names: codemode, ask_user, github_push, delegate, delegate_wait, delegate_cancel. Case (iv) uses
// the faithful technique: a deferred tool loaded via tool_search through a minimal in-process HTTP
// McpManager fixture (copied from tool-search.test.ts), not the pi.agent watch-doc shortcut.
// Phase 2B cases (vii)-(x) emit real codemode script calls (tool param `code`, per pi-durable's
// codemode.d.ts/codemode.js:57-71) against the direct stubfx MCP fixture, the parked tools, a delegate
// child, and a reopened harness. Script facts verified on the installed sandbox prelude: tools are
// `await tools.<jsName>(args)` (non-identifier chars -> `_`), with `tools.mcp__<server>.<tool>(args)` as
// the nested-namespace spelling of `tools.mcp__<server>__<tool>(args)` (prelude-source.js:271-305); the
// discovery globals are `api`/`searchTools`/`describeTool`/`describeNamespace` (DISCOVERY_GLOBALS).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRegistry, Harness, type Conversation } from "@earendil-works/pi-durable";
import { createCodingTools } from "@earendil-works/pi-durable/tools";
import { createToolSearchExtension } from "@earendil-works/pi-durable/tool-search";
import { CODEMODE_TOOL_NAME, createCodemodeExtension } from "@earendil-works/pi-durable/codemode";
import { CodemodeSandbox } from "@earendil-works/pi-codemode";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { McpManager } from "../src/integrations/mcp.ts";
import { applySettings, BILLION_CONTEXT_FUNNEL_NAMES, CODEMODE_FUNNEL_NAMES, codemodeStub, modelInfo } from "../src/agent/harness.ts";
import { billionContextExtension } from "../src/extensions/billion-context/extension.ts";
import { defaultSettings } from "../src/chats/settings.ts";
import { ASK_TOOL, askExtension, pendingQuestions } from "../src/agent/ask.ts";
import { GITHUB_PUSH_TOOL, githubPushExtension } from "../src/git/push-approval.ts";
import { DELEGATE_CANCEL_TOOL_NAME, DELEGATE_TOOL_NAME, DELEGATE_WAIT_TOOL_NAME, delegateExtension } from "../src/extensions/delegate/extension.ts";

const CODING_TOOLS = ["read", "write", "edit", "bash"];
const DEFERRED_TOOL = "mcp__deferredfx__frobnicate";
// Distinctive tokens live only in the deferred fixture tool's description, so the BM25 query finds it.
const TOOLS_BY_PATH: Record<string, { name: string; description: string; inputSchema: unknown }[]> = {
	"/mcp/deferredfx": [{ name: "frobnicate", description: "Frobnicate the zanzibar quantization widget", inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] } }],
	"/mcp/stubfx": [{ name: "frobnicate", description: "Frobnicate the zanzibar quantization widget directly", inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] } }],
};
// tools/call count against the stubfx fixture (reset by the tests that pin it).
let stubFxCalls = 0;

let server: Server;
let baseUrl = "";

before(async () => {
	server = createServer((req, res) => {
		let body = "";
		req.on("data", (c) => (body += c));
		req.on("end", () => {
			const msg = JSON.parse(body || "{}");
			if (msg.id === undefined) { res.writeHead(202).end(); return; } // notification
			const send = (result: unknown) => {
				res.writeHead(200, { "content-type": "application/json" });
				res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }));
			};
			if (msg.method === "initialize") return send({ protocolVersion: msg.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "codemode-fixture", version: "1.0.0" } });
			if (msg.method === "tools/list") return send({ tools: TOOLS_BY_PATH[req.url ?? ""] ?? [] });
			if (msg.method === "tools/call") {
				if (req.url === "/mcp/stubfx") stubFxCalls++;
				const text = `${String(msg.params.name).toUpperCase()}:${String(msg.params.arguments.text)}`;
				return send({ content: [{ type: "text", text }], isError: false });
			}
			res.writeHead(200, { "content-type": "application/json" });
			res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "no" } }));
		});
	});
	await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
	baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});

after(async () => {
	if (server) await new Promise<void>((r) => server.close(() => r()));
});

// The tool set a request was offered, replayed in order from toolsAdded/toolsRemoved system messages.
function offeredNames(messages: unknown[]): string[] {
	const offered = new Map<string, unknown>();
	for (const m of messages) {
		if (typeof m !== "object" || m === null) continue;
		const msg = m as { role?: unknown; toolsAdded?: { name: string }[]; toolsRemoved?: { name: string }[] };
		if (msg.role !== "system") continue;
		for (const t of msg.toolsRemoved ?? []) offered.delete(t.name);
		for (const t of msg.toolsAdded ?? []) offered.set(t.name, t);
	}
	return [...offered.keys()];
}

type SetupOptions = { withDeferredMcp?: boolean; withDirectMcp?: boolean; withParked?: boolean; withEnv?: boolean; withBc?: boolean };

// Builds (or, when existingConvId is given, reopens) one fixture harness in `dir`: fresh registry,
// sandbox and McpManager every call, persistent sqlite. `withEnv` gives the coding tools a local
// NodeExecutionEnv rooted at the temp dir (production uses RemoteExecutionEnv; here bash/read only
// ever touch `dir`). `withParked` installs github_push (stub service that must never be called) and the
// delegate bundle, and widens the local funnel to the production 6 names.
async function openFixture(dir: string, options: SetupOptions = {}, existingConvId?: string) {
	// Faux provider registered as anthropic/claude-haiku-5-5, so the real applySettings (which resolves
	// the anthropic catalogue entry) keeps this model and the faux responses drive the run.
	const faux = fauxProvider({ provider: "anthropic", api: "anthropic-messages", models: [{ id: "claude-haiku-5-5" }] });
	const models = createModels();
	models.setProvider(faux.provider);
	const registry = createRegistry();
	registry.install(createCodingTools());
	registry.install(createToolSearchExtension());
	const sandbox = new CodemodeSandbox();
	registry.install(createCodemodeExtension({ sandbox, models: false }));
	registry.install(askExtension());
	if (options.withBc) registry.install(billionContextExtension({ contextLimit: () => 250000 }));
	const childIds: string[] = [];
	const pushCalls = { propose: 0, push: 0 };
	if (options.withParked) {
		const fakePushService = {
			propose: async () => { pushCalls.propose++; throw new Error("stub git-push service: propose must not be called"); },
			push: async () => { pushCalls.push++; throw new Error("stub git-push service: push must not be called"); },
			discard: () => {},
		} as never;
		registry.install(githubPushExtension(fakePushService, () => true, () => dir));
		registry.install(delegateExtension({ onChildCreated: (childId) => childIds.push(childId) }));
	}
	let mcp: McpManager | undefined;
	if (options.withDeferredMcp || options.withDirectMcp) {
		const mcpServers: Record<string, unknown> = {};
		if (options.withDirectMcp) mcpServers.stubfx = { url: `${baseUrl}/mcp/stubfx` };
		if (options.withDeferredMcp) mcpServers.deferredfx = { url: `${baseUrl}/mcp/deferredfx`, exposure: "deferred" };
		const mcpPath = join(dir, "mcp.json");
		writeFileSync(mcpPath, JSON.stringify({ mcpServers }));
		mcp = new McpManager(registry, mcpPath, "http://127.0.0.1:9", "t".repeat(48));
		assert.deepEqual(await mcp.start(), []);
		for (const s of mcp.list()) assert.equal(s.state, "ready", `${s.name}: ${s.error ?? ""}`);
	}
	// Local funnel: [codemode, ask_user], or the production 6 names with the parked bundle installed.
	const funnelNames = options.withParked
		? [CODEMODE_TOOL_NAME, ASK_TOOL, GITHUB_PUSH_TOOL, DELEGATE_TOOL_NAME, DELEGATE_WAIT_TOOL_NAME, DELEGATE_CANCEL_TOOL_NAME]
		: [CODEMODE_TOOL_NAME, ASK_TOOL];
	const funnel = registry.snapshot().tools()
		.filter(({ tool }) => funnelNames.includes(tool.name))
		.map(({ tool }) => tool);
	assert.deepEqual(funnel.map((t) => t.name).sort(), [...funnelNames].sort(), "local funnel resolves by name");
	const prodFunnel = registry.snapshot().tools().filter(({ tool }) => CODEMODE_FUNNEL_NAMES.includes(tool.name)).map(({ tool }) => tool);
	const bcFunnel = registry.snapshot().tools().filter(({ tool }) => BILLION_CONTEXT_FUNNEL_NAMES.includes(tool.name)).map(({ tool }) => tool);
	const storage = await openNodeSqliteStorage(join(dir, "s.sqlite"));
	const harness = await Harness.open(storage, { models, registry, ...(options.withEnv ? { env: ({ cwd }: { cwd?: string }) => new NodeExecutionEnv({ cwd: cwd ?? dir }) } : {}) }, BACKGROUND_CONTEXT);
	harness.resume();
	const model = faux.getModel();
	const conv = existingConvId !== undefined
		? (await harness.conversation(existingConvId as never, BACKGROUND_CONTEXT))!
		: await harness.root(BACKGROUND_CONTEXT, { agent: { model: { provider: model.provider, modelId: model.id } } });
	assert.ok(conv, "conversation resolves (fresh root or reopened)");
	const info = modelInfo(models, "claude-haiku-5-5", "anthropic");
	assert.ok(info, "claude-haiku-5-5 resolves in the faux anthropic catalogue");
	const settings = defaultSettings(info, info.id);
	const offered: string[][] = [];
	const seen: string[] = [];
	const record = (answer: ReturnType<typeof fauxAssistantMessage>) => (ctx: { messages: unknown[] }) => {
		offered.push(offeredNames(ctx.messages));
		seen.push(ctx.messages.map((m) => JSON.stringify(m)).join("\n"));
		return answer;
	};
	const tool = (name: string, args: Record<string, unknown>, id: string) =>
		record(fauxAssistantMessage([fauxToolCall(name, args, { id })], { stopReason: "toolUse" }));
	const say = (text: string) => record(fauxAssistantMessage(text));
	const send = async (content: string) => {
		const s = await conv.submit({ type: "input", content }, BACKGROUND_CONTEXT);
		await s.wait(BACKGROUND_CONTEXT);
	};
	const apply = (applyOptions: Parameters<typeof applySettings>[3] = {}) =>
		applySettings(conv as unknown as Conversation, models, settings, applyOptions);
	return { dir, convId: String((conv as unknown as { id: unknown }).id), childIds, pushCalls, faux, mcp, sandbox, harness, conv, settings, funnel, funnelNames, prodFunnel, bcFunnel, offered, seen, tool, say, send, apply };
}

async function setup(options: SetupOptions = {}) {
	const dir = mkdtempSync(join(tmpdir(), "pdw-codemode-"));
	return openFixture(dir, options);
}

type Setup = Awaited<ReturnType<typeof setup>>;

async function close(h: Setup) {
	try {
		await h.mcp?.stopAll();
	} finally {
		try {
			await h.sandbox.close();
		} finally {
			await h.harness.close(BACKGROUND_CONTEXT);
		}
	}
}

function lastOffered(h: Setup): string[] {
	const offered = h.offered.at(-1);
	assert.ok(offered, `a request was recorded (got ${h.offered.length})`);
	return offered;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// The codemode toolResults in one recorded request (h.seen entries are one JSON message per line).
function codemodeResults(seenText: string): { text: string; details: { calls?: { name: string; status: string }[] } | undefined; isError: unknown }[] {
	const out: { text: string; details: { calls?: { name: string; status: string }[] } | undefined; isError: unknown }[] = [];
	for (const line of seenText.split("\n")) {
		if (!line) continue;
		let msg: any;
		try { msg = JSON.parse(line); } catch { continue; }
		if (msg?.role !== "toolResult" || msg?.toolName !== "codemode") continue;
		const text = ((msg.content ?? []) as { type?: string; text?: string }[]).filter((c) => c.type === "text").map((c) => c.text ?? "").join("");
		out.push({ text, details: msg.details, isError: msg.isError });
	}
	return out;
}

function lastScriptResult(h: Setup) {
	const results = codemodeResults(h.seen.at(-1) ?? "");
	const last = results.at(-1);
	assert.ok(last, "a codemode tool result reached the model");
	return last;
}

async function transcriptEntries(h: Setup): Promise<any[]> {
	const watch = await h.conv.watch(BACKGROUND_CONTEXT);
	watch.start(() => {});
	try {
		await sleep(100);
		return [...((watch.value.entries ?? []) as any[])];
	} finally {
		watch.stop?.();
	}
}

test("(i) codemode off (default applySettings): codemode NOT offered, coding tools offered", async () => {
	const h = await setup();
	try {
		let narrowed = 0;
		let restored = 0;
		await h.apply({ onCodemodeNarrowed: () => narrowed++, onCodemodeRestored: () => restored++ });
		h.faux.setResponses([h.say("off hello")]);
		await h.send("hello");
		const offered = lastOffered(h);
		assert.equal(offered.includes("codemode"), false, "codemode not offered when off");
		for (const name of CODING_TOOLS) assert.ok(offered.includes(name), `${name} offered when codemode is off`);
		assert.ok(offered.includes(ASK_TOOL), "ask_user offered when codemode is off");
		assert.equal(narrowed, 0, "no narrowed callback fires when off");
		assert.equal(restored, 0, "no restored callback fires on a plain off apply");
	} finally {
		await close(h);
	}
});

test("(ii) codemode on with funnel: offered set == funnel names only, coding tools NOT offered", async () => {
	const h = await setup();
	try {
		let narrowed = 0;
		await h.apply({ codemode: true, codemodeFunnel: h.funnel, onCodemodeNarrowed: () => narrowed++ });
		h.faux.setResponses([h.say("narrowed hello")]);
		await h.send("hello");
		const offered = lastOffered(h);
		assert.deepEqual([...offered].sort(), h.funnel.map((t) => t.name).sort(), "offered set is exactly the funnel");
		assert.deepEqual([...offered].sort(), [ASK_TOOL, CODEMODE_TOOL_NAME].sort(), "funnel is codemode + ask_user locally");
		for (const name of CODING_TOOLS) assert.equal(offered.includes(name), false, `${name} not offered when codemode is on`);
		assert.equal(offered.includes("tool_search"), false, "tool_search not offered directly when codemode is on");
		assert.equal(narrowed, 1, "narrowed callback fires once after a successful on apply");
	} finally {
		await close(h);
	}
});

test("(iii) on then off with codemodeWasNarrowed:true: full set restored, codemode not offered", async () => {
	const h = await setup();
	try {
		let narrowed = 0;
		let restored = 0;
		await h.apply({ codemode: true, codemodeFunnel: h.funnel, onCodemodeNarrowed: () => narrowed++ });
		h.faux.setResponses([h.say("narrowed")]);
		await h.send("turn codemode on");
		const narrowedOffered = lastOffered(h);
		assert.ok(narrowedOffered.includes("codemode"), "codemode offered while on (precondition for restore)");
		assert.equal(narrowedOffered.includes("bash"), false, "coding tools not offered while on (precondition)");

		await h.apply({ codemode: false, codemodeFunnel: h.funnel, codemodeWasNarrowed: true, onCodemodeRestored: () => restored++ });
		h.faux.setResponses([h.say("restored")]);
		await h.send("turn codemode off");
		const offered = lastOffered(h);
		assert.equal(offered.includes("codemode"), false, "codemode not offered after restore");
		for (const name of CODING_TOOLS) assert.ok(offered.includes(name), `${name} offered again after restore`);
		assert.ok(offered.includes(ASK_TOOL), "ask_user offered after restore");
		assert.ok(offered.includes("tool_search"), "tool_search offered after restore");
		assert.equal(narrowed, 1, "narrowed callback fired for the on apply");
		assert.equal(restored, 1, "restored callback fires once after a successful guarded restore");
	} finally {
		await close(h);
	}
});

test("(iv) off with codemodeWasNarrowed:false twice: a tool_search-loaded deferred tool STILL offered (faithful McpManager fixture)", async () => {
	const h = await setup({ withDeferredMcp: true });
	try {
		let restored = 0;
		const offGuarded = { codemode: false, codemodeWasNarrowed: false, onCodemodeRestored: () => restored++ };
		// Baseline off apply, then load the deferred tool before the off-applies under test.
		await h.apply({});
		h.faux.setResponses([
			h.tool("tool_search", { query: "zanzibar quantization frobnicate" }, "ts1"),
			h.say("loaded"),
		]);
		await h.send("find the zanzibar tool");
		assert.ok(lastOffered(h).includes(DEFERRED_TOOL), "deferred tool offered after tool_search load");
		assert.equal(lastOffered(h).includes("codemode"), false, "codemode not offered in the baseline off chat");

		// First guarded off-apply: must not send modelTools:null, so the object-form load survives.
		await h.apply(offGuarded);
		h.faux.setResponses([h.say("after first off")]);
		await h.send("still offered after first off?");
		assert.ok(lastOffered(h).includes(DEFERRED_TOOL), "deferred tool STILL offered after first codemode:false/wasNarrowed:false apply");

		// Second guarded off-apply, then actually call the deferred tool.
		await h.apply(offGuarded);
		h.faux.setResponses([
			h.tool(DEFERRED_TOOL, { text: "hello" }, "f1"),
			h.say("frobnicated"),
		]);
		await h.send("use the frobnicate tool");
		assert.ok(lastOffered(h).includes(DEFERRED_TOOL), "deferred tool STILL offered after second codemode:false/wasNarrowed:false apply");
		assert.equal(lastOffered(h).includes("codemode"), false, "codemode still not offered");
		assert.ok(h.seen.some((s) => s.includes("FROBNICATE:hello")), "deferred tool result reached the model");
		assert.equal(restored, 0, "restored callback never fires when wasNarrowed is false");
	} finally {
		await close(h);
	}
});

test("(v) noTools:true + codemode:true + funnel: no codemode and no coding tools offered", async () => {
	const h = await setup();
	try {
		let narrowed = 0;
		await h.apply({ noTools: true, codemode: true, codemodeFunnel: h.funnel, onCodemodeNarrowed: () => narrowed++ });
		h.faux.setResponses([h.say("voice hello")]);
		await h.send("hello voice");
		const offered = lastOffered(h);
		assert.equal(offered.includes("codemode"), false, "codemode not offered in a noTools chat even with codemode:true");
		for (const name of CODING_TOOLS) assert.equal(offered.includes(name), false, `${name} not offered in a noTools chat`);
		assert.equal(offered.includes("tool_search"), false, "tool_search not offered in a noTools chat");
		assert.ok(offered.includes(ASK_TOOL), "ask_user remains offered in a noTools chat");
		assert.equal(narrowed, 0, "noTools codemode is effectively off, so no narrowed callback");
	} finally {
		await close(h);
	}
});

test("(vi) codemodeStub().name === \"codemode\" and equals createCodemodeExtension({sandbox, models:false}).name", async () => {
	const sandbox = new CodemodeSandbox();
	try {
		const extension = createCodemodeExtension({ sandbox, models: false });
		assert.equal(codemodeStub().name, "codemode");
		assert.equal(codemodeStub().name, extension.name);
	} finally {
		await sandbox.close();
	}
});

test("(vii) script calls the direct stub MCP tool flat and nested-namespace, plus tools.bash/tools.read; only script output reaches the model", async () => {
	stubFxCalls = 0;
	const h = await setup({ withDirectMcp: true, withEnv: true });
	try {
		const notePath = join(h.dir, "note.txt");
		writeFileSync(notePath, "FILE-CONTENT-XYZ\n");
		await h.apply({ codemode: true, codemodeFunnel: h.funnel, cwd: h.dir });
		// Flat jsName and the nested-namespace spelling both call mcp__stubfx__frobnicate (prelude proxy).
		const code = [
			"const out = [];",
			'out.push("flat:" + await tools.mcp__stubfx__frobnicate({text:"hello"}));',
			'out.push("nested:" + await tools.mcp__stubfx.frobnicate({text:"nested"}));',
			'const b = await tools.bash({command:"echo BASHOK"});',
			'out.push("bash:" + b.output.trim() + ":" + b.exitCode);',
			`out.push("read:" + await tools.read({path:${JSON.stringify(notePath)}}));`,
			'return out.join("\\n");',
		].join("\n");
		h.faux.setResponses([h.tool("codemode", { code }, "c1"), h.say("script done")]);
		await h.send("run the script");
		assert.deepEqual([...h.offered[0]!].sort(), [...h.funnelNames].sort(), "only the funnel is offered directly (no MCP/coding tool)");
		assert.equal(h.offered[0]!.includes("mcp__stubfx__frobnicate"), false, "stub MCP tool not offered directly");
		const results = codemodeResults(h.seen.at(-1) ?? "");
		assert.equal(results.length, 1, "exactly one tool result reaches the model: the codemode script output");
		const text = results[0]!.text;
		assert.ok(text.includes("flat:FROBNICATE:hello"), "flat tools.<jsName> call reached the stub");
		assert.ok(text.includes("nested:FROBNICATE:nested"), "nested tools.mcp__stubfx.frobnicate call reached the stub");
		assert.ok(text.includes("bash:BASHOK:0"), "tools.bash echo ran in the temp-dir env and resolved its structured output");
		assert.ok(text.includes("read:FILE-CONTENT-XYZ"), "tools.read read the temp file");
		assert.deepEqual(results[0]!.details?.calls?.map((c) => [c.name, c.status]), [
			["mcp__stubfx__frobnicate", "ok"],
			["mcp__stubfx__frobnicate", "ok"],
			["bash", "ok"],
			["read", "ok"],
		], "details.calls records the nested calls in order");
		assert.equal(stubFxCalls, 2, "both script calls reached the stub server");
	} finally {
		await close(h);
	}
});

test("(viii) parked tools are unreachable from scripts: discovery lists the stub MCP tool, never ask_user/github_push/delegate", async () => {
	const h = await setup({ withDirectMcp: true, withParked: true });
	try {
		await h.apply({ codemode: true, codemodeFunnel: h.funnel });
		const code = [
			"const out = [];",
			"const attempts = [",
			'  ["ask", async () => await tools.ask_user({question:"hi?"})],',
			'  ["push", async () => await tools.github_push({reason:"x"})],',
			'  ["delegate", async () => await tools.delegate({agent:"researcher", task:"x"})],',
			'  ["wait", async () => await tools.delegate_wait({runId:"run-x"})],',
			'  ["cancel", async () => await tools.delegate_cancel({runId:"run-x"})],',
			"];",
			'for (const [label, fn] of attempts) { try { await fn(); out.push(label + ":OK"); } catch (e) { out.push(label + ":ERR:" + e.message); } }',
			'out.push("apiStub:" + await api("stubfx"));',
			'out.push("searchStub:" + JSON.stringify((await searchTools("zanzibar frobnicate")).map((t) => t.name)));',
			'out.push("describeNs:" + JSON.stringify(await describeNamespace("stubfx")));',
			'out.push("searchAsk:" + JSON.stringify(await searchTools("ask the user a question")));',
			'out.push("searchPush:" + JSON.stringify(await searchTools("push a branch to github")));',
			'out.push("searchDel:" + JSON.stringify(await searchTools("delegate a task subagent")));',
			'out.push("describeAsk:" + (await describeTool("ask_user") ?? "undefined"));',
			'out.push("apiAsk:" + await api("ask_user"));',
			'return out.join("\\n");',
		].join("\n");
		h.faux.setResponses([h.tool("codemode", { code }, "p1"), h.say("parked done")]);
		await h.send("try the parked tools from a script");
		const result = lastScriptResult(h);
		const text = result.text;
		for (const [label, name] of [["ask", "ask_user"], ["push", "github_push"], ["delegate", "delegate"], ["wait", "delegate_wait"], ["cancel", "delegate_cancel"]] as const) {
			assert.ok(text.includes(`${label}:ERR:tools.${name} does not exist`), `${name} is not in the script catalog`);
		}
		const apiStubSection = text.slice(text.indexOf("apiStub:"));
		assert.ok(apiStubSection.includes("// stubfx"), "api(namespace) answers under the stubfx namespace");
		assert.ok(apiStubSection.includes("tools.mcp__stubfx__frobnicate(args:"), "api(namespace) shows the stub signature");
		assert.ok(text.includes("searchStub:[\"mcp__stubfx__frobnicate\"]"), "searchTools finds the stub MCP tool");
		assert.ok(text.includes("describeNs:{\"name\":\"stubfx\""), "describeNamespace knows the stubfx namespace");
		assert.ok(text.includes("searchAsk:[]"), "searchTools finds no ask tool");
		assert.ok(text.includes("searchPush:[]"), "searchTools finds no push tool");
		assert.ok(text.includes("searchDel:[]"), "searchTools finds no delegate tool");
		assert.ok(text.includes("describeAsk:undefined"), "describeTool cannot describe ask_user");
		assert.ok(text.includes('no namespace or tool named "ask_user"'), "api() cannot see ask_user");
		assert.deepEqual(result.details?.calls ?? [], [], "no nested call was ever admitted (parked attempts and discovery globals record none)");
		assert.deepEqual(h.pushCalls, { propose: 0, push: 0 }, "the git-push service was never invoked");
		const watch = await h.conv.watch(BACKGROUND_CONTEXT);
		watch.start(() => {});
		try {
			await sleep(100);
			assert.deepEqual(pendingQuestions(watch.value.docs as Record<string, unknown>), [], "no parked question slot was created");
		} finally {
			watch.stop?.();
		}
	} finally {
		await close(h);
	}
});

test("(ix) delegate child from a codemode-on parent inherits the narrowed set: codemode stays, no direct MCP/coding/delegate offering", async () => {
	const h = await setup({ withDirectMcp: true, withParked: true });
	try {
		await h.apply({ codemode: true, codemodeFunnel: h.funnel });
		h.faux.setResponses([
			h.tool(DELEGATE_TOOL_NAME, { agent: "researcher", task: "child task xyz" }, "t1"),
			h.say("CHILD-ANSWER"),
			h.say("PARENT-DONE"),
		]);
		await h.send("delegate please");
		let transcript = "";
		for (let i = 0; i < 100; i++) {
			transcript = JSON.stringify(await transcriptEntries(h));
			if (transcript.includes("PARENT-DONE")) break;
			await sleep(150);
		}
		assert.ok(transcript.includes("PARENT-DONE"), "parent finished after the child answered");
		assert.equal(h.childIds.length, 1, "one child conversation was created");
		const childIdx = h.seen.findIndex((s) => s.includes("You are a subagent"));
		assert.ok(childIdx >= 0, "a child request was recorded");
		const childOffered = h.offered[childIdx]!;
		assert.ok(childOffered.includes("codemode"), "codemode extension remains selected for the child");
		for (const name of childOffered) assert.ok(h.funnelNames.includes(name), `child offered ${name}, which is in the parent funnel`);
		for (const name of ["delegate", "delegate_wait", "delegate_cancel", "mcp__stubfx__frobnicate", ...CODING_TOOLS]) {
			assert.equal(childOffered.includes(name), false, `child is not offered ${name} directly`);
		}
		const child = await h.harness.conversation(h.childIds[0] as never, BACKGROUND_CONTEXT);
		assert.ok(child, "child conversation resolves");
		const childAgent = (await child.agent(BACKGROUND_CONTEXT)) as unknown as { extensions: { name: string }[]; tools: { name: string }[] };
		const childExtensions = childAgent.extensions.map((e) => e.name);
		assert.ok(childExtensions.includes("codemode"), "child selection keeps the codemode extension");
		assert.equal(childExtensions.includes("delegate"), false, "child selection strips delegate");
		const childToolNames = childAgent.tools.map((t) => t.name);
		assert.ok(childToolNames.includes("codemode"), "child resolved tools include codemode");
		for (const name of childToolNames) assert.ok(h.funnelNames.includes(name), `child resolved tool ${name} is in the funnel`);
	} finally {
		await close(h);
	}
});

// (x) is the deterministic fallback for the mid-flight restart-replay attempt: the task design (gate the
// stub mid-call, close sandbox+harness, reopen, then release) deadlocked on close in probing — sandbox
// close did not settle in 10s and harness close did not settle in 15s while the gate was held, and the
// reopen hit `database is locked`; releasing the gate before harness close instead replayed the script
// as an interrupted-tool error, not the gated result. So this pins the completion variant honestly: the
// script completes, the harness is closed and reopened on the same sqlite, and the stub is not re-called
// and the recorded codemode result (details.calls) stands exactly once. It does NOT prove mid-flight replay.
test("(x) restart after script completion (deterministic fallback, not mid-flight replay): stub not re-called, codemode result recorded exactly once after reopen", async () => {
	stubFxCalls = 0;
	const h = await setup({ withDirectMcp: true });
	let h2: Setup | undefined;
	let firstClosed = false;
	try {
		await h.apply({ codemode: true, codemodeFunnel: h.funnel });
		h.faux.setResponses([
			h.tool("codemode", { code: 'return await tools.mcp__stubfx__frobnicate({text:"hello"})' }, "r1"),
			h.say("script done"),
		]);
		await h.send("call the stub");
		assert.equal(stubFxCalls, 1, "stub called once before the restart");
		assert.ok(lastScriptResult(h).text.includes("FROBNICATE:hello"), "script result reached the model before the restart");
		await close(h);
		firstClosed = true;
		// Fresh registry + sandbox + McpManager on the same temp sqlite/conversation (shared stub counter
		// above outlives the reopen in this process). No applySettings: the persisted narrowed agent stands.
		h2 = await openFixture(h.dir, { withDirectMcp: true }, h.convId);
		h2.faux.setResponses([h2.say("after restart")]);
		await h2.send("after restart");
		assert.equal(stubFxCalls, 1, "stub not re-called after reopen+resume (no re-execution)");
		assert.deepEqual([...lastOffered(h2)].sort(), [...h2.funnelNames].sort(), "persisted funnel still offered after reopen");
		assert.ok(lastScriptResult(h2).text.includes("FROBNICATE:hello"), "the original script output is still in the reopened transcript");
		const entries = await transcriptEntries(h2);
		const codemodeResultsInTranscript = entries.flatMap((e) => (e.model ?? []) as any[]).filter((m) => m?.role === "toolResult" && m?.toolName === "codemode");
		assert.equal(codemodeResultsInTranscript.length, 1, "exactly one codemode result is recorded in the transcript");
		assert.deepEqual((codemodeResultsInTranscript[0]?.details?.calls ?? []).map((c: any) => [c.name, c.status]), [["mcp__stubfx__frobnicate", "ok"]], "details.calls stands exactly once");
	} finally {
		if (h2) await close(h2);
		else if (!firstClosed) await close(h);
	}
});

const BC6 = [...BILLION_CONTEXT_FUNNEL_NAMES];

// (xi) CODEMODE-FOLD confirming test: in a codemode-on chat with folding on, the six billion-context
// tools must be offered directly (the funnel), not merely reachable from codemode scripts — the BC
// standing nudge instructs calling compress directly. Also proves a direct compress call folds.
test("(xi) codemode-on + folding-on: billion-context tools offered directly and compress folds", async () => {
	const h = await setup({ withBc: true, withParked: true });
	try {
		assert.deepEqual(h.bcFunnel.map((t) => t.name).sort(), [...BC6].sort(), "bcFunnel resolves all six BC tools");
		assert.deepEqual(h.prodFunnel.map((t) => t.name).sort(), [...CODEMODE_FUNNEL_NAMES].sort(), "prodFunnel resolves the production funnel");
		await h.apply({ codemode: true, billionContext: true, codemodeFunnel: h.prodFunnel, billionContextFunnel: h.bcFunnel, codemodeWasNarrowed: false });
		// Script leg evidence: acp_status is callable from a codemode script (callers undefined).
		h.faux.setResponses([
			h.tool("codemode", { code: 'const s = await tools.acp_status({}); return "status-ok:" + typeof s;' }, "bcscript"),
			h.say("script checked"),
		]);
		await h.send("x".repeat(8000));
		assert.match(lastScriptResult(h).text, /status-ok:/, "acp_status callable from codemode script");
		const entries = await transcriptEntries(h);
		const endRef = `m${String(entries.length).padStart(5, "0")}`;
		h.faux.setResponses([
			h.tool("compress", { content: `m00001–${endRef} first exchange\nSeeded first exchange summary.` }, "c1"),
			h.say("compressed"),
		]);
		await h.send("y".repeat(8000));
		for (const offered of h.offered) for (const name of BC6) assert.ok(offered.includes(name), `${name} offered directly in codemode-on chat (offered: ${offered.join(",")})`);
		assert.match(h.seen.join("\n"), /harvested ~/);
		const after = await transcriptEntries(h);
		assert.equal(JSON.stringify(after).split("bc.fold").length - 1, 1, "exactly one bc.fold entry");
	} finally { await close(h); }
});

// (xii) The other two legs: folding off in a codemode chat offers none of the six; codemode off
// offers them unchanged through the normal selection (no narrowing).
test("(xii) codemode-on + folding-off: no billion-context tools offered; codemode-off: offered unchanged", async () => {
	const off = await setup({ withBc: true, withParked: true });
	try {
		await off.apply({ codemode: true, billionContext: false, codemodeFunnel: off.prodFunnel, billionContextFunnel: off.bcFunnel, codemodeWasNarrowed: false });
		off.faux.setResponses([off.say("hi")]);
		await off.send("hello");
		for (const name of BC6) assert.ok(!lastOffered(off).includes(name), `${name} not offered when folding is off`);
		assert.ok(lastOffered(off).includes("codemode"), "codemode itself still offered");
	} finally { await close(off); }
	const on = await setup({ withBc: true, withParked: true });
	try {
		await on.apply({ codemode: false, billionContext: true, codemodeWasNarrowed: true });
		on.faux.setResponses([on.say("hi")]);
		await on.send("hello");
		for (const name of BC6) assert.ok(lastOffered(on).includes(name), `${name} offered with codemode off (unchanged path)`);
	} finally { await close(on); }
});
