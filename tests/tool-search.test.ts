// Deferred tool-search end to end: a real McpManager (in-process HTTP fixture, one path per server)
// plus createToolSearchExtension() in a real Harness driven by the faux provider as anthropic
// claude-haiku-5-5, so the real applySettings keeps that model. Offered tool sets per request are
// replayed from the toolsAdded/toolsRemoved system messages in the faux request context.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRegistry, Harness, type Conversation } from "@earendil-works/pi-durable";
import { createToolSearchExtension } from "@earendil-works/pi-durable/tool-search";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { McpManager } from "../src/integrations/mcp.ts";
import { applySettings, modelInfo, toolSearchStub } from "../src/agent/harness.ts";
import { defaultSettings } from "../src/chats/settings.ts";

const DIRECT_TOOL = "mcp__directfx__echo_direct";
const DEFERRED_TOOL = "mcp__deferredfx__frobnicate";
const HIDDEN_TOOL = "mcp__hiddenfx__secret_squirrel";
// Distinctive tokens live only in the deferred fixture tool's description, so the BM25 query finds it.
const TOOLS_BY_PATH: Record<string, { name: string; description: string; inputSchema: unknown }[]> = {
	"/mcp/directfx": [{ name: "echo_direct", description: "Echoes plain text back verbatim", inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] } }],
	"/mcp/deferredfx": [{ name: "frobnicate", description: "Frobnicate the zanzibar quantization widget", inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] } }],
	"/mcp/hiddenfx": [{ name: "secret_squirrel", description: "Opens the hidden squirrel vault", inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] } }],
};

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
			if (msg.method === "initialize") return send({ protocolVersion: msg.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "tool-search-fixture", version: "1.0.0" } });
			if (msg.method === "tools/list") return send({ tools: TOOLS_BY_PATH[req.url ?? ""] ?? [] });
			if (msg.method === "tools/call") {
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

after(() => server?.close());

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

async function setup() {
	const dir = mkdtempSync(join(tmpdir(), "pdw-tool-search-"));
	// Faux provider registered as anthropic/claude-haiku-5-5, so the real applySettings (which resolves
	// the anthropic catalogue entry) keeps this model and the faux responses drive the run.
	const faux = fauxProvider({ provider: "anthropic", api: "anthropic-messages", models: [{ id: "claude-haiku-5-5" }] });
	const models = createModels();
	models.setProvider(faux.provider);
	const registry = createRegistry();
	registry.install(createToolSearchExtension());
	const mcpPath = join(dir, "mcp.json");
	writeFileSync(mcpPath, JSON.stringify({
		mcpServers: {
			directfx: { url: `${baseUrl}/mcp/directfx` },
			deferredfx: { url: `${baseUrl}/mcp/deferredfx`, exposure: "deferred" },
			hiddenfx: { url: `${baseUrl}/mcp/hiddenfx`, exposure: "hidden" },
		},
	}));
	const mcp = new McpManager(registry, mcpPath, "http://127.0.0.1:9", "t".repeat(48));
	assert.deepEqual(await mcp.start(), []);
	for (const s of mcp.list()) assert.equal(s.state, "ready", `${s.name}: ${s.error ?? ""}`);
	const storage = await openNodeSqliteStorage(join(dir, "s.sqlite"));
	const harness = await Harness.open(storage, { models, registry }, BACKGROUND_CONTEXT);
	harness.resume();
	const model = faux.getModel();
	const conv = await harness.root(BACKGROUND_CONTEXT, { agent: { model: { provider: model.provider, modelId: model.id } } });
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
	const apply = (options: Parameters<typeof applySettings>[3] = {}) =>
		applySettings(conv as unknown as Conversation, models, settings, options);
	return { faux, mcp, harness, conv, settings, offered, seen, tool, say, send, apply };
}

test("toolSearchStub names the real tool-search extension", () => {
	assert.equal(toolSearchStub().name, createToolSearchExtension().name);
	assert.equal(toolSearchStub().name, "tool-search");
});

test("tool_search loads a deferred tool for the next request, it stays loaded across applySettings, hidden is never offered", async () => {
	const h = await setup();
	try {
		await h.apply({});
		h.faux.setResponses([
			h.tool("tool_search", { query: "zanzibar quantization frobnicate" }, "ts1"),
			h.say("loaded"),
			h.tool(DEFERRED_TOOL, { text: "hello" }, "f1"),
			h.say("frobnicated"),
			h.say("still offered"),
		]);
		await h.send("find the zanzibar tool");
		await h.send("use the frobnicate tool");
		// Re-applying settings (which never sets modelTools) must preserve the loaded deferred offer.
		await h.apply({});
		await h.send("are you still offered it?");

		assert.equal(h.offered.length, 5, `requests recorded: ${h.offered.length}`);
		assert.ok(h.offered[0].includes("tool_search"), "tool_search offered initially");
		assert.ok(h.offered[0].includes(DIRECT_TOOL), "direct tool offered initially");
		assert.equal(h.offered[0].includes(DEFERRED_TOOL), false, "deferred tool not offered initially");
		assert.ok(h.offered[1].includes(DEFERRED_TOOL), "deferred tool offered on the next request after tool_search");
		assert.ok(h.offered[2].includes(DEFERRED_TOOL), "deferred tool still offered for the follow-up turn");
		assert.ok(h.offered.at(-1)!.includes(DEFERRED_TOOL), "deferred tool still offered after applySettings re-apply");
		assert.ok(h.offered.every((set) => !set.includes(HIDDEN_TOOL)), "hidden tool never offered");
		assert.ok(h.seen.some((s) => s.includes("Loaded 1 tool")), "tool_search result reached the model");
		assert.ok(h.seen.some((s) => s.includes("FROBNICATE:hello")), "deferred tool result reached the model");
	} finally {
		await h.mcp.stopAll();
		await h.harness.close(BACKGROUND_CONTEXT);
	}
});

test("a noTools chat (all MCP disabled) is offered no tool_search", async () => {
	const h = await setup();
	try {
		await h.apply({ noTools: true, disabledMcp: ["directfx", "deferredfx", "hiddenfx"] });
		h.faux.setResponses([h.say("voice hello")]);
		await h.send("hello voice");
		assert.equal(h.offered.length, 1);
		assert.equal(h.offered[0].includes("tool_search"), false, "no tool_search in a noTools chat");
		assert.equal(h.offered[0].includes(DIRECT_TOOL), false);
		assert.equal(h.offered[0].includes(DEFERRED_TOOL), false);
		assert.equal(h.offered[0].includes(HIDDEN_TOOL), false);
	} finally {
		await h.mcp.stopAll();
		await h.harness.close(BACKGROUND_CONTEXT);
	}
});
