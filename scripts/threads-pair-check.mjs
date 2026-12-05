// Measured pair: same 3-turn conversation, (a) full history resent each turn (no thread) vs (b) message thread
// (create, then continue with only the new message). Logs per-request usage fields and rate-limit headers.
// Run: ANTHROPIC_API_KEY="$(cat secrets/anthropic_api_key)" node scripts/threads-pair-check.mjs
// Model claude-haiku-5-5, maxTokens 8, ~3.5k input tokens per request, 12 requests total (about a few cents).
// Never prints the key or headers other than anthropic-ratelimit-* counters.
import { readFileSync } from "node:fs";

const key = process.env.ANTHROPIC_API_KEY;
if (!key) throw new Error("set ANTHROPIC_API_KEY");
const filler = readFileSync(new URL("../docs/templates/long-filler.txt", import.meta.url), "utf8");
const MODEL = "claude-haiku-5-5";
const BETA = "message-threads-2026-08-12";
const SYSTEM = "You are a test agent. Reply with OK only.";
const turns = [
	"Here is a reference document:\n" + filler + "\nReply with OK.",
	"Reply with OK again.",
	"Reply with OK once more.",
];

async function call(label, body, cache) {
	const payload = { model: MODEL, max_tokens: 8, ...body };
	if (cache) payload.cache_control = { type: "ephemeral" };
	const res = await fetch("https://api.anthropic.com/v1/messages", {
		method: "POST",
		headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "anthropic-beta": BETA, "content-type": "application/json" },
		body: JSON.stringify(payload),
	});
	const json = await res.json();
	if (!res.ok) throw new Error(label + " HTTP " + res.status + " " + JSON.stringify(json.error ?? json).slice(0, 300));
	const u = json.usage;
	const rl = res.headers.get("anthropic-ratelimit-input-tokens-remaining");
	console.log(`${label} thread=${body.thread?.type ?? "none"} in=${u.input_tokens} cacheWrite=${u.cache_creation_input_tokens ?? 0} cacheRead=${u.cache_read_input_tokens ?? 0} out=${u.output_tokens} itpmRemaining=${rl}`);
	return json;
}

async function arm(name, cache) {
	console.log(`--- ${name} (cache ${cache ? "on" : "off"})`);
	// (a) no thread: resend full history each turn
	const history = [];
	for (let i = 0; i < turns.length; i++) {
		history.push({ role: "user", content: turns[i] });
		const r = await call(`${name} a turn${i + 1}`, { system: SYSTEM, messages: history }, cache);
		history.push({ role: "assistant", content: r.content });
	}
}

async function threadArm(cache) {
	console.log(`--- thread (cache ${cache ? "on" : "off"})`);
	let prev = null;
	for (let i = 0; i < turns.length; i++) {
		const body = i === 0
			? { system: SYSTEM, messages: [{ role: "user", content: turns[i] }], thread: { type: "create" } }
			: { messages: [{ role: "user", content: turns[i] }], thread: { type: "continue", previous_message_id: prev } };
		const r = await call(`thread turn${i + 1}`, body, cache);
		prev = r.id;
	}
}

await arm("nothread", false);
await threadArm(false);
await arm("nothread", true);
await threadArm(true);
