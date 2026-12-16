// Message threads and tools: the app runs with threads on by default, so a continue must not lose tools.
// A fake Anthropic endpoint records each request body; nothing here calls the real API.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { streamSimple } from "@earendil-works/pi-ai/api/anthropic-messages";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import { messageThreadsEnabled, withMessageThreadsSetting } from "../src/agent/message-threads.ts";
import { freePort } from "./helpers/free-port.ts";

type Body = Record<string, any>;

async function startFake(respond: (n: number, res: ServerResponse, body: Body) => void) {
	const requests: Body[] = [];
	const port = await freePort();
	const server = createServer((req: IncomingMessage, res: ServerResponse) => {
		let raw = "";
		req.on("data", (chunk) => (raw += chunk));
		req.on("end", () => {
			const body = JSON.parse(raw || "{}");
			requests.push(body);
			respond(requests.length, res, body);
		});
	});
	await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
	return { requests, baseUrl: `http://127.0.0.1:${port}`, close: () => new Promise<void>((r) => server.close(() => r())) };
}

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

function threadNotFound(res: ServerResponse) {
	const body = { type: "error", error: { type: "not_found_error", message: "thread not found", details: { error_code: "thread_not_found" } } };
	res.writeHead(404, { "content-type": "application/json" });
	res.end(JSON.stringify(body));
}

const read = { name: "read", description: "Read a file", parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] } };
const bash = { name: "bash", description: "Run a command", parameters: { type: "object", properties: { command: { type: "string" } }, required: ["command"] } };
const sys = (content: string, toolsAdded: unknown[] = []) => ({ role: "system", content, toolsAdded, timestamp: Date.now() });
const user = (content: string) => ({ role: "user", content, timestamp: Date.now() });

function model(baseUrl: string) {
	return {
		id: "claude-haiku-5-5", name: "claude-haiku-5-5", api: "anthropic-messages", provider: "anthropic", baseUrl,
		reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 200000, maxTokens: 64, compat: { supportsMessageThreads: true },
	} as never;
}

// Runs one turn through pi-ai and returns the assistant message to put in the next turn's history.
async function turn(m: unknown, messages: unknown[], sessionId: string, provider = streamSimple) {
	const stream = provider(m as never, { messages } as never, { apiKey: "test", sessionId } as never);
	const result = (await stream.result()) as { content: unknown[]; usage: unknown; stopReason: string };
	return { role: "assistant", content: result.content, api: "anthropic-messages", provider: "anthropic", model: "claude-haiku-5-5", usage: result.usage, stopReason: result.stopReason, timestamp: Date.now() };
}

test("threads on: create carries tools, continue omits them and the server keeps them", async () => {
	const fake = await startFake((n, res) => sseReply(res, `msg_${n}`));
	try {
		const m = model(fake.baseUrl);
		const u1 = user("hi");
		const a1 = await turn(m, [sys("sys", [read]), u1], "t-keep");
		await turn(m, [sys("sys", [read]), u1, a1, user("again")], "t-keep");
		assert.equal(fake.requests.length, 2);
		const [create, cont] = fake.requests as [Body, Body];
		assert.deepEqual(create.thread, { type: "create" });
		assert.ok(Array.isArray(create.tools) && create.tools.length === 1, "create carries the tool");
		assert.equal(cont.thread?.type, "continue");
		assert.equal(cont.tools, undefined, "continue omits tools (server keeps the thread's tools)");
		assert.equal(cont.system, undefined, "continue omits system");
		assert.equal(cont.messages.length, 1, "continue sends only the new user message");
	} finally {
		await fake.close();
	}
});

test("tools added mid-chat: the next request starts a new thread with the new tool list", async () => {
	const fake = await startFake((n, res) => sseReply(res, `msg_${n}`));
	try {
		const m = model(fake.baseUrl);
		const u1 = user("hi");
		const a1 = await turn(m, [sys("sys", [read]), u1], "t-add");
		await turn(m, [sys("sys", [read]), u1, a1, sys("tools changed", [bash]), user("now use bash")], "t-add");
		const second = fake.requests[1]!;
		assert.deepEqual(second.thread, { type: "create" }, "a changed tool list must not continue the old thread");
		const names = (second.tools as { name: string }[]).map((t) => t.name).sort();
		assert.deepEqual(names, ["bash", "read"]);
	} finally {
		await fake.close();
	}
});

test("thread_not_found on continue: replays a full create request with tools and the whole history", async () => {
	const fake = await startFake((n, res) => (n === 2 ? threadNotFound(res) : sseReply(res, `msg_${n}`)));
	try {
		const m = model(fake.baseUrl);
		const u1 = user("hi");
		const a1 = await turn(m, [sys("sys", [read]), u1], "t-404");
		await turn(m, [sys("sys", [read]), u1, a1, user("again")], "t-404");
		assert.equal(fake.requests.length, 3, "continue (rejected), then a replay");
		assert.equal(fake.requests[1]!.thread?.type, "continue");
		const replay = fake.requests[2]!;
		assert.deepEqual(replay.thread, { type: "create" });
		assert.ok(Array.isArray(replay.tools) && replay.tools.length === 1, "replay carries tools");
		assert.equal(replay.messages.length, 3, "replay carries the full history");
	} finally {
		await fake.close();
	}
});

test("PI_MESSAGE_THREADS=off: no thread field, tools and full history on every request", async () => {
	const fake = await startFake((n, res) => sseReply(res, `msg_${n}`));
	try {
		const m = model(fake.baseUrl);
		const provider = withMessageThreadsSetting(anthropicProvider(), false);
		const u1 = user("hi");
		const a1 = await turn(m, [sys("sys", [read]), u1], "t-off", provider.streamSimple);
		await turn(m, [sys("sys", [read]), u1, a1, user("again")], "t-off", provider.streamSimple);
		for (const body of fake.requests) {
			assert.equal(body.thread, undefined);
			assert.ok(Array.isArray(body.tools) && body.tools.length === 1);
		}
		assert.equal(fake.requests[1]!.messages.length, 3);
	} finally {
		await fake.close();
	}
});

test("messageThreadsEnabled: on unless PI_MESSAGE_THREADS is off", () => {
	assert.equal(messageThreadsEnabled({}), true);
	assert.equal(messageThreadsEnabled({ PI_MESSAGE_THREADS: "on" }), true);
	assert.equal(messageThreadsEnabled({ PI_MESSAGE_THREADS: " OFF " }), false);
});
