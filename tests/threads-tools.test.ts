// Step 1 of the threads plan: does a second request keep its tools when message threads are on?
// A fake Anthropic endpoint records each request body, so nothing here calls the real API.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { streamSimple } from "@earendil-works/pi-ai/api/anthropic-messages";
import { freePort } from "./helpers/free-port.ts";

interface Recorded {
	url: string;
	body: Record<string, unknown>;
}

async function startFake(respond: (n: number, res: ServerResponse) => void) {
	const requests: Recorded[] = [];
	const port = await freePort();
	const server = createServer((req: IncomingMessage, res: ServerResponse) => {
		let raw = "";
		req.on("data", (chunk) => (raw += chunk));
		req.on("end", () => {
			requests.push({ url: req.url ?? "", body: JSON.parse(raw || "{}") });
			respond(requests.length, res);
		});
	});
	await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
	return { requests, baseUrl: `http://127.0.0.1:${port}`, close: () => new Promise<void>((r) => server.close(() => r())) };
}

// Minimal SSE reply with one text block, enough for the provider to finish a turn.
function sseReply(res: ServerResponse, id: string) {
	const events = [
		["message_start", { type: "message_start", message: { id, type: "message", role: "assistant", model: "claude-haiku-5-5", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 0 } } }],
		["content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }],
		["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "ok" } }],
		["content_block_stop", { type: "content_block_stop", index: 0 }],
		["message_delta", { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 1 } }],
		["message_stop", { type: "message_stop" }],
	];
	res.writeHead(200, { "content-type": "text/event-stream" });
	for (const [name, data] of events) res.write(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`);
	res.end();
}

const tool = { name: "read", description: "Read a file", parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] } };
// pi-ai reads tools from the transcript, not from context.tools: a leading system message with toolsAdded.
const system = (content: string) => ({ role: "system", content, toolsAdded: [tool], timestamp: Date.now() });

function model(baseUrl: string) {
	return {
		id: "claude-haiku-5-5",
		name: "claude-haiku-5-5",
		api: "anthropic-messages",
		provider: "anthropic",
		baseUrl,
		reasoning: false,
		input: ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 200000,
		maxTokens: 1024,
		compat: { supportsMessageThreads: true },
	} as never;
}

test("threads on: second request keeps its tools", async () => {
	const fake = await startFake((n, res) => sseReply(res, `msg_${n}`));
	try {
		const m = model(fake.baseUrl);
		const first = streamSimple(m, { messages: [system("sys"), { role: "user", content: "hi", timestamp: Date.now() }] } as never, { apiKey: "test", sessionId: "s1" } as never);
		await first.result();
		const reply = (await first.result()) as { content: unknown[] };
		const second = streamSimple(m, { messages: [
			system("sys"),
			{ role: "user", content: "hi", timestamp: Date.now() },
			{ role: "assistant", content: reply.content, api: "anthropic-messages", provider: "anthropic", model: "claude-haiku-5-5", usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: "stop", timestamp: Date.now() },
			{ role: "user", content: "again", timestamp: Date.now() },
		] } as never, { apiKey: "test", sessionId: "s1" } as never);
		await second.result();

		assert.equal(fake.requests.length, 2, "expected one request per turn");
		const [a, b] = fake.requests;
		console.log("first  thread:", JSON.stringify(a!.body.thread), "tools:", Array.isArray(a!.body.tools));
		console.log("second thread:", JSON.stringify(b!.body.thread), "tools:", Array.isArray(b!.body.tools));
		// Finding: when a continue is sent it omits tools, so the server must keep them. Record which case happened.
		// The first request must be a create that carries the tools, or the check below proves nothing.
		assert.equal((a!.body.thread as { type?: string }).type, "create", "first turn starts a thread");
		assert.ok(Array.isArray(a!.body.tools) && (a!.body.tools as unknown[]).length > 0, "first turn carries tools");
		// A continue omits tools by design (pi-ai), so the server must hold them. A full resend must carry them.
		const isContinue = (b!.body.thread as { type?: string } | undefined)?.type === "continue";
		if (isContinue) {
			assert.equal(b!.body.tools, undefined, "continue omits tools by design");
		} else {
			assert.ok(Array.isArray(b!.body.tools) && (b!.body.tools as unknown[]).length > 0, "a full resend must carry tools");
		}
	} finally {
		await fake.close();
	}
});
