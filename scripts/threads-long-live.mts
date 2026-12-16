// Long live test of message threads with tools (claude-haiku-5-5, real API). Not part of npm test.
// Phase A (one process): 14 turns; a codeword is given on turn 1 and asked back on turn 14. Every 3rd turn asks for a
//   tool call and feeds back a tool result. A new tool (grep) is added mid-chat (turn 8), which must force a new create.
//   Then an idle gap of IDLE_SECONDS (default 360, past the ~5 min thread lifetime), then 2 more turns.
// Phase B (new process, `--resume`): loads the saved transcript and asks for the codeword; a fresh process has no thread,
//   so the first request must be a create carrying tools.
// Each request is logged as shape only: thread type, tool names, message count, HTTP status, and error code if any.
// Run: ANTHROPIC_API_KEY="$(cat secrets/anthropic_api_key)" node --import tsx scripts/threads-long-live.mts
//      then (after phase A prints DONE): ANTHROPIC_API_KEY=... node --import tsx scripts/threads-long-live.mts --resume
// Transcript file: /tmp/threads-long-live.json (no key). Costs roughly 0.1 USD (about 20 requests of 4-6k input tokens).
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { streamSimple } from "@earendil-works/pi-ai/api/anthropic-messages";
import { dropThinkingBeforeToolChange } from "../src/agent/message-threads.ts";

if (!process.env.ANTHROPIC_API_KEY) throw new Error("set ANTHROPIC_API_KEY (see the comment at the top)");
const apiKey = process.env.ANTHROPIC_API_KEY;
const RESUME = process.argv.includes("--resume");
const IDLE_SECONDS = Number(process.env.IDLE_SECONDS ?? 360);
const FILE = "/tmp/threads-long-live.json";
const FILLER = readFileSync(new URL("../docs/templates/long-filler.txt", import.meta.url), "utf8").slice(0, 3000);

const realFetch = globalThis.fetch;
let requests = 0;
globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
	const body = typeof init?.body === "string" ? JSON.parse(init.body) : {};
	requests++;
	const tools = Array.isArray(body.tools) ? body.tools.map((t: { name: string }) => t.name).join("|") : "absent";
	const res = await realFetch(input as RequestInfo, init);
	let code = "";
	if (!res.ok) {
		const text = await res.clone().text();
		code = " error=" + text.slice(0, 400);
	}
	console.log(`  req#${requests} thread=${body.thread?.type ?? "none"} tools=${tools} messages=${body.messages?.length ?? 0} http=${res.status}${code}`);
	return res;
}) as typeof fetch;

const TOOLS = [
	{ name: "read", description: "Read a file", parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] } },
	{ name: "bash", description: "Run a shell command", parameters: { type: "object", properties: { command: { type: "string" } }, required: ["command"] } },
];
const GREP = { name: "grep", description: "Search files for a pattern", parameters: { type: "object", properties: { pattern: { type: "string" } }, required: ["pattern"] } };
const now = () => Date.now();
const model = {
	id: "claude-haiku-5-5", name: "claude-haiku-5-5", api: "anthropic-messages", provider: "anthropic",
	baseUrl: "https://api.anthropic.com", reasoning: false, input: ["text"],
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 200000, maxTokens: 80,
	compat: { supportsMessageThreads: process.env.NOTHREAD !== "1" },
} as never;
const sessionId = "long-live-" + now();
const opts = { apiKey, sessionId, maxTokens: 80 } as never;

type Block = { type: string; id?: string; name?: string; text?: string };
type Reply = { content: Block[]; stopReason: string; usage: unknown; [k: string]: unknown };
const describe = (r: Reply) => r.content.map((c) => c.type + (c.name ? ":" + c.name : "")).join(",") + " stop=" + r.stopReason;
const text = (r: Reply) => r.content.filter((c) => c.type === "text").map((c) => c.text).join(" ");
const sysMsg = (toolsAdded: unknown[]) => ({ role: "system", content: "You are a test agent. Reply in at most 12 words. Use tools when asked.", toolsAdded, timestamp: now() });

let history: any[] = [];
let failures = 0;
const check = (ok: boolean, label: string) => { console.log((ok ? "PASS " : "FAIL ") + label); if (!ok) failures++; };

async function ask(prompt: string): Promise<Reply> {
	history.push({ role: "user", content: prompt, timestamp: now() });
	const r = (await streamSimple(model, { messages: dropThinkingBeforeToolChange(history) } as never, opts).result()) as Reply;
	history.push({ ...r, role: "assistant", api: "anthropic-messages", provider: "anthropic", model: "claude-haiku-5-5", timestamp: now() });
	console.log(`  turn: ${describe(r)} | ${text(r).slice(0, 100)} | usage=${JSON.stringify(r.usage)}`);
	return r;
}
async function toolRound(prompt: string, wantName: string): Promise<Reply> {
	const r = await ask(prompt);
	const call = r.content.find((c) => c.type === "toolCall" || c.type === "tool_use") as Block | undefined;
	check(!!call && call.name === wantName, `tool call ${wantName} requested`);
	if (call) {
		history.push({ role: "toolResult", toolCallId: call.id, toolName: call.name, content: [{ type: "text", text: "result for " + call.name }], isError: false, timestamp: now() });
		await ask("Briefly say what the tool returned.");
	}
	return r;
}

if (!RESUME) {
	history = [sysMsg(TOOLS), { role: "user", content: "Remember this codeword for later: BLUEFOX-7. Just reply OK.", timestamp: now() }];
	await ask("Remember this codeword for later: BLUEFOX-7. Just reply OK.");
	for (let i = 2; i <= 14; i++) {
		if (i === 8) {
			history.push(sysMsg([GREP]));
			console.log("  -- added tool grep mid-chat (turn 8)");
			await ask("Now also reply with the word READY.");
			continue;
		}
		if (i % 3 === 0) await toolRound(`Turn ${i}: call the read tool on /tmp/t${i}.txt. Do not answer in text.`, "read");
		else await ask(`Turn ${i}: ${FILLER.slice(0, 200)} Reply OK.`);
	}
	console.log(`-- idle ${IDLE_SECONDS}s`);
	await new Promise((res) => setTimeout(res, IDLE_SECONDS * 1000));
	const after = await ask("Turn 15 after the idle gap: call the bash tool with command: echo idle. Do not answer in text.");
	check(after.content.some((c) => c.name === "bash"), "bash called after idle gap");
	const grep = await ask("Turn 16: call the grep tool with pattern foo. Do not answer in text.");
	check(grep.content.some((c) => c.name === "grep"), "grep (added mid-chat) still callable");
	const recall = await ask("What codeword did I ask you to remember? Answer with the codeword only.");
	check(text(recall).includes("BLUEFOX-7"), "codeword recalled in phase A (" + text(recall).slice(0, 40) + ")");
	writeFileSync(FILE, JSON.stringify(history));
	console.log(`DONE phase A. requests=${requests}. transcript saved to ${FILE}. Now run with --resume.`);
} else {
	if (!existsSync(FILE)) throw new Error("no transcript; run phase A first");
	history = JSON.parse(readFileSync(FILE, "utf8"));
	history.push({ role: "user", content: "Turn 17 after a restart: what codeword did I ask you to remember? Codeword only.", timestamp: now() });
	const r = (await streamSimple(model, { messages: dropThinkingBeforeToolChange(history) } as never, opts).result()) as Reply;
	console.log(`  turn: ${describe(r)} | ${text(r).slice(0, 100)}`);
	check(text(r).includes("BLUEFOX-7"), "codeword recalled after restart");
	check(requests === 1, "first request after restart is a single create (requests=" + requests + ")");
}
console.log(failures === 0 ? "RESULT: all checks passed" : `RESULT: ${failures} check(s) failed`);
