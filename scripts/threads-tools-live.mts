// Live check: do tools survive a real thread through a tool round trip? (claude-haiku-5-5, real API)
// Turn 1 (create): asks for a read tool call. Turn 2 (continue): sends the tool result, asks for a short answer.
// Turn 3 (continue): asks for the bash tool. Each request is logged as shape only (thread type, tools, message count).
// Run: ANTHROPIC_API_KEY="$(cat secrets/anthropic_api_key)" node --import tsx scripts/threads-tools-live.mts
// Costs about one cent (three haiku calls, maxTokens 80). Not part of npm test. Never prints the key.
import { streamSimple } from "@earendil-works/pi-ai/api/anthropic-messages";

if (!process.env.ANTHROPIC_API_KEY) throw new Error("set ANTHROPIC_API_KEY (see the comment at the top)");
const apiKey = process.env.ANTHROPIC_API_KEY;

const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
	const body = typeof init?.body === "string" ? JSON.parse(init.body) : {};
	console.log(`request: thread=${JSON.stringify(body.thread?.type ?? null)} tools=${Array.isArray(body.tools) ? body.tools.map((t: { name: string }) => t.name).join("|") : "absent"} messages=${body.messages?.length ?? 0}`);
	const res = await realFetch(input as RequestInfo, init);
	console.log(`  http=${res.status}`);
	return res;
}) as typeof fetch;

const tools = [
	{ name: "read", description: "Read a file", parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] } },
	{ name: "bash", description: "Run a shell command", parameters: { type: "object", properties: { command: { type: "string" } }, required: ["command"] } },
	{ name: "write", description: "Write a file", parameters: { type: "object", properties: { path: { type: "string" }, content: { type: "string" } }, required: ["path", "content"] } },
	{ name: "edit", description: "Edit a file", parameters: { type: "object", properties: { path: { type: "string" }, oldText: { type: "string" }, newText: { type: "string" } }, required: ["path", "oldText", "newText"] } },
];
const now = () => Date.now();
const sys = { role: "system", content: "You are a test agent. Use the tools when asked. Reply briefly.", toolsAdded: tools, timestamp: now() };
const model = {
	id: "claude-haiku-5-5", name: "claude-haiku-5-5", api: "anthropic-messages", provider: "anthropic",
	baseUrl: "https://api.anthropic.com", reasoning: false, input: ["text"],
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 200000, maxTokens: 80,
	compat: { supportsMessageThreads: true },
} as never;
const opts = { apiKey, sessionId: "tools-live-" + now(), maxTokens: 80 } as never;

type Reply = { content: { type: string; id?: string; name?: string }[]; stopReason: string; responseId?: string; [k: string]: unknown };
const asHistory = (r: Reply) => ({ ...r, role: "assistant", api: "anthropic-messages", provider: "anthropic", model: "claude-haiku-5-5", timestamp: now() });
const describe = (r: Reply) => r.content.map((c) => c.type + (c.name ? ":" + c.name : "")).join(",") + " stop=" + r.stopReason;

const history: unknown[] = [sys, { role: "user", content: "Call the read tool on path /tmp/x.txt. Do not answer in text.", timestamp: now() }];
const r1 = (await streamSimple(model, { messages: history } as never, opts).result()) as Reply;
console.log("turn1 " + describe(r1));
const call1 = r1.content.find((c) => c.type === "toolCall" || c.type === "tool_use") as { id: string; name: string } | undefined;
if (!call1) throw new Error("turn1: no tool call");

history.push(asHistory(r1), { role: "toolResult", toolCallId: call1.id, toolName: call1.name, content: [{ type: "text", text: "hello from the file" }], isError: false, timestamp: now() });
history.push({ role: "user", content: "In one short sentence, what did the file say?", timestamp: now() });
const r2 = (await streamSimple(model, { messages: history } as never, opts).result()) as Reply;
console.log("turn2 " + describe(r2));

history.push(asHistory(r2), { role: "user", content: "Now call the bash tool with command: echo hi. Do not answer in text.", timestamp: now() });
const r3 = (await streamSimple(model, { messages: history } as never, opts).result()) as Reply;
console.log("turn3 " + describe(r3));
const bashCall = r3.content.some((c) => c.type === "toolCall" || c.type === "tool_use") && r3.content.some((c) => c.name === "bash");
console.log(bashCall ? "RESULT: tools survived a thread round trip (bash called on turn 3)" : "RESULT: turn 3 did not call bash");
