// Step 2 of the threads plan: does the real Anthropic server keep tools across a thread continue?
// Turn 1 carries tools (thread create). Turn 2 omits tools (pi-ai continue) and asks for the read tool;
// if the server remembers the tools, the reply is a tool_use block.
// Run: ANTHROPIC_API_KEY="$(cat secrets/anthropic_api_key)" node --import tsx scripts/threads-live-check.mts
// Costs about one cent (two tiny haiku calls, maxTokens 80). Not part of npm test.
import { streamSimple } from "@earendil-works/pi-ai/api/anthropic-messages";

if (!process.env.ANTHROPIC_API_KEY) throw new Error("set ANTHROPIC_API_KEY (see the comment at the top)");
const apiKey = process.env.ANTHROPIC_API_KEY;

// Log only the shape of each request (thread type, whether tools are present); never headers or the key.
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
	const body = typeof init?.body === "string" ? JSON.parse(init.body) : {};
	console.log("request: thread=" + JSON.stringify(body.thread?.type ?? body.thread ?? null) + " tools=" + (Array.isArray(body.tools) ? body.tools.length : "absent"));
	return realFetch(input as RequestInfo, init);
}) as typeof fetch;

const tool = { name: "read", description: "Read a file", parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] } };
const system = (content: string) => ({ role: "system", content, toolsAdded: [tool], timestamp: Date.now() });
const user = (content: string) => ({ role: "user", content, timestamp: Date.now() });
const model = {
	id: "claude-haiku-5-5", name: "claude-haiku-5-5", api: "anthropic-messages", provider: "anthropic",
	baseUrl: "https://api.anthropic.com", reasoning: false, input: ["text"],
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 200000, maxTokens: 80,
	compat: { supportsMessageThreads: true },
} as never;
const opts = { apiKey, sessionId: "threads-live-" + Date.now(), maxTokens: 80 } as never;

const first = streamSimple(model, { messages: [system("You are a test agent. Reply briefly."), user("Say hi.")] } as never, opts);
const r1 = (await first.result()) as { content: { type: string }[]; stopReason: string; usage: unknown };
console.log("turn1 stop=" + r1.stopReason + " blocks=" + r1.content.map((c) => c.type).join(",") + " usage=" + JSON.stringify(r1.usage));

const second = streamSimple(model, { messages: [
	system("You are a test agent. Reply briefly."),
	user("Say hi."),
	{ ...r1, api: "anthropic-messages", provider: "anthropic", model: "claude-haiku-5-5", timestamp: Date.now() },
	user("Call the read tool on path /tmp/x.txt. Do not answer in text."),
] } as never, opts);
const r2 = (await second.result()) as { content: { type: string; name?: string }[]; stopReason: string; usage: unknown };
console.log("turn2 stop=" + r2.stopReason + " blocks=" + r2.content.map((c) => c.type + (c.name ? ":" + c.name : "")).join(",") + " usage=" + JSON.stringify(r2.usage));
const kept = r2.content.some((c) => c.type === "toolCall" || c.type === "tool_use");
console.log(kept ? "RESULT: server kept tools across the continue (tool call returned)" : "RESULT: no tool call on continue (tools not kept, or model declined)");
