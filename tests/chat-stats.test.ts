// Chat stats footer: pi.usage ledger totals + anchored context estimate (src/chat-stats.ts), Pi-style
// formatting (public/chat-stats-view.js), and statics for the wiring (server payload, #chatstats span,
// view handler, PUBLIC_FILES entry).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { usageTotals, contextTokens, chatStats, type StatsEntry } from "../src/chat-stats.ts";
import { chatStatsText, formatTokens, cacheHitRate } from "../public/chat-stats-view.js";

const usage = (over: Record<string, number> = {}) => ({
	input: 1000, output: 200, cacheRead: 800, cacheWrite: 100, totalTokens: 2100,
	cost: { input: 0.001, output: 0.002, cacheRead: 0.0001, cacheWrite: 0.0002, total: 0.0033 },
	...over,
});

test("usageTotals sums the models and tools buckets, cost included", () => {
	const docs = {
		"pi.usage": {
			models: { "anthropic/claude-x": usage(), "openai/gpt-y": usage({ input: 500, cost: { total: 0.0017 } }) },
			tools: { web_search: usage({ input: 10, output: 0, cacheRead: 0, cacheWrite: 0, cost: { total: 0.0001 } }) },
		},
	};
	const t = usageTotals(docs);
	assert.equal(t.input, 1510);
	assert.equal(t.output, 400);
	assert.equal(t.cacheRead, 1600);
	assert.equal(t.cacheWrite, 200);
	assert.ok(Math.abs(t.costUsd - (0.0033 + 0.0017 + 0.0001)) < 1e-9, `cost ${t.costUsd}`);
});

test("usageTotals is zero and safe when the ledger is absent or malformed", () => {
	assert.deepEqual(usageTotals(undefined), { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0 });
	assert.deepEqual(usageTotals({}), { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0 });
	const bad = usageTotals({ "pi.usage": { models: { a: { input: "lots", output: -5, cost: {} }, b: null }, tools: 42 } });
	assert.deepEqual(bad, { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0 });
});

const user = (text: string) => ({ role: "user", content: text, timestamp: 1 });
const assistant = (totalTokens: number) => ({
	role: "assistant",
	content: [{ type: "text", text: "answer" }],
	api: "anthropic-messages", provider: "anthropic", model: "claude-x", timestamp: 2, stopReason: "stop",
	usage: { ...usage(), totalTokens },
});

test("contextTokens anchors on the newest assistant usage", () => {
	const entries = [
		{ model: [user("question")] },
		{ model: [assistant(100_000)] },
	] as unknown as StatsEntry[];
	assert.equal(contextTokens(entries), 100_000);
});

test("contextTokens estimates the tail after the anchor and falls back without usage", () => {
	const withTail = [
		{ model: [assistant(10_000)] },
		{ model: [user("x ".repeat(4000))] },
	] as unknown as StatsEntry[];
	const tokens = contextTokens(withTail);
	assert.ok(tokens !== null && tokens > 10_000, `tokens ${tokens}`);
	const noUsage = [{ model: [user("hello world, this is a longer message to estimate")] }] as unknown as StatsEntry[];
	const estimated = contextTokens(noUsage);
	assert.ok(estimated !== null && estimated > 0, `estimated ${estimated}`);
});

test("contextTokens is null with no messages", () => {
	assert.equal(contextTokens(undefined), null);
	assert.equal(contextTokens([]), null);
	assert.equal(contextTokens([{ model: [] }]), null);
});

test("chatStats combines totals, context estimate and limits", () => {
	const docs = { "pi.usage": { models: { "anthropic/claude-x": usage() } } };
	const entries = [{ model: [assistant(50_000)] }] as unknown as StatsEntry[];
	const s = chatStats(docs, entries, 100_000, 1_000_000);
	assert.equal(s.input, 1000);
	assert.equal(s.contextTokens, 50_000);
	assert.equal(s.contextLimit, 100_000);
	assert.equal(s.contextWindow, 1_000_000);
});

test("formatTokens follows Pi's k/M formatting", () => {
	assert.equal(formatTokens(0), "0");
	assert.equal(formatTokens(999), "999");
	assert.equal(formatTokens(1234), "1.2k");
	assert.equal(formatTokens(12345), "12k");
	assert.equal(formatTokens(1234567), "1.2M");
	assert.equal(formatTokens(12345678), "12M");
});

test("cacheHitRate is cacheRead over billed prompt tokens, null at zero", () => {
	assert.equal(cacheHitRate({ input: 1000, cacheRead: 800, cacheWrite: 200 }), 40);
	assert.equal(cacheHitRate({ input: 0, cacheRead: 0, cacheWrite: 0 }), null);
	assert.equal(cacheHitRate(null), null);
});

test("chatStatsText renders the Pi-style parts and omits zero ones", () => {
	const shown = chatStatsText({
		input: 1234, output: 300, cacheRead: 450, cacheWrite: 120, costUsd: 0.42,
		contextTokens: 12_400, contextLimit: 200_000, contextWindow: 1_000_000,
	});
	assert.ok(shown);
	assert.match(shown.text, /↑1\.2k/);
	assert.match(shown.text, /↓300/);
	assert.match(shown.text, /R450/);
	assert.match(shown.text, /W120/);
	// 450 / (1234+450+120) = 24.9%
	assert.match(shown.text, /CH24\.9%/);
	assert.match(shown.text, /\$0\.420/);
	assert.match(shown.text, /ctx 6\.2%/);
	assert.match(shown.title, /Context ~12k of 200k limit \(model window 1\.0M\)/);
	assert.match(shown.title, /Input 1,234/);
	assert.match(shown.title, /Cost \$0\.420/);
});

test("chatStatsText shows nothing until there is usage or context", () => {
	assert.equal(chatStatsText(null), null);
	assert.equal(chatStatsText(undefined), null);
	assert.equal(chatStatsText({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0, contextTokens: null, contextLimit: 100_000, contextWindow: 0 }), null);
	const onlyCtx = chatStatsText({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0, contextTokens: 5000, contextLimit: 100_000, contextWindow: 0 });
	assert.equal(onlyCtx?.text, "ctx 5.0%");
});

test("wiring: span in the actions row, view handler, server payload and PUBLIC_FILES", () => {
	const html = readFileSync(join(process.cwd(), "public/index.html"), "utf8");
	assert.match(html, /id="chatstats"/);
	const app = readFileSync(join(process.cwd(), "public/app.js"), "utf8");
	assert.match(app, /chat-stats-view\.js/);
	assert.match(app, /showChatStats\(msg\.stats\)/);
	const server = readFileSync(join(process.cwd(), "src/server.ts"), "utf8");
	assert.match(server, /"chat-stats-view\.js"/);
	assert.match(server, /stats: statsFor\(call\.value\)/);
	assert.match(server, /stats: statsFor\(watch\.value\)/);
});
