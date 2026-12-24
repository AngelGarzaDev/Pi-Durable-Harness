// Chat stats footer: pi.usage ledger totals + anchored context estimate (src/chats/chat-stats.ts), Pi-style
// formatting (public/views/chat-stats-view.js), and statics for the wiring (server payload, #chatstats span,
// view handler, PUBLIC_FILES entry).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { usageTotals, contextTokens, chatStats, lastOutputTps, type StatsEntry } from "../src/chats/chat-stats.ts";
import { EMERGENCY_AT, GENTLE_AT, estimateTokens } from "../src/extensions/billion-context/nudge.ts";
import { chatStatsText, enforcementNotice, formatTokens, formatTps, cacheHitRate, contextLevel } from "../public/views/chat-stats-view.js";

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
const timedAssistant = (output: number, durationMs?: number) => ({
	...assistant(1000),
	usage: { ...usage(), output },
	...(durationMs === undefined ? {} : { durationMs }),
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

test("lastOutputTps uses the newest completed response with a usable duration", () => {
	const entries = [
		{ model: [timedAssistant(100, 1000)] },
		{ model: [timedAssistant(400, 2000)] },
	] as unknown as StatsEntry[];
	assert.deepEqual(lastOutputTps(entries), { outputTps: 200, outputTokens: 400, durationMs: 2000 });
});

test("lastOutputTps skips pending, zero-output and undated newer messages", () => {
	const entries = [
		{ model: [timedAssistant(212, 5000)] },
		{ model: [user("follow-up")] },
		{ model: [timedAssistant(999)] },
		{ model: [timedAssistant(0, 1000)] },
	] as unknown as StatsEntry[];
	const rate = lastOutputTps(entries);
	assert.ok(rate);
	assert.ok(Math.abs(rate.outputTps - 42.4) < 1e-9, `rate ${rate.outputTps}`);
	assert.equal(rate.outputTokens, 212);
	assert.equal(rate.durationMs, 5000);
});

test("lastOutputTps is null when no completed response qualifies", () => {
	assert.equal(lastOutputTps(undefined), null);
	assert.equal(lastOutputTps([]), null);
	assert.equal(lastOutputTps([{ model: [user("hi")] }] as unknown as StatsEntry[]), null);
	assert.equal(lastOutputTps([{ model: [assistant(1000)] }] as unknown as StatsEntry[]), null);
	for (const durationMs of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
		assert.equal(lastOutputTps([{ model: [timedAssistant(100, durationMs)] }] as unknown as StatsEntry[]), null, `durationMs ${durationMs}`);
	}
	const malformed = timedAssistant(100, 1000) as unknown as Record<string, unknown>;
	malformed.usage = { ...(malformed.usage as Record<string, unknown>), output: "100" };
	assert.equal(lastOutputTps([{ model: [malformed] }] as unknown as StatsEntry[]), null);
});

test("chatStats combines totals, context estimate and limits", () => {
	const docs = { "pi.usage": { models: { "anthropic/claude-x": usage() } } };
	const entries = [{ model: [assistant(50_000)] }] as unknown as StatsEntry[];
	const s = chatStats(docs, entries, 100_000, 1_000_000);
	assert.equal(s.input, 1000);
	assert.equal(s.contextTokens, 50_000);
	assert.equal(s.outputTps, null);
	assert.equal(s.lastOutputTokens, 0);
	assert.equal(s.lastDurationMs, 0);
	assert.equal(s.contextLimit, 100_000);
	assert.equal(s.contextWindow, 1_000_000);
	// The footer colours follow the nudge levels: the payload carries the nudge.ts constants themselves,
	// so retuning GENTLE_AT/EMERGENCY_AT there retunes the colours (this fails if they are ever hardcoded).
	assert.equal(s.nudgeGentle, GENTLE_AT);
	assert.equal(s.nudgeEmergency, EMERGENCY_AT);
});

test("the footer % and the nudge trigger measure context with the same estimator", () => {
	// chatStats' contextTokens is exactly estimateTokens (nudge.ts) over the same messages, so an 80%
	// footer reading is the reading at which the gentle nudge fires — no second, divergent estimator.
	const entries = [{ model: [assistant(50_000), user("x".repeat(350))] }] as unknown as StatsEntry[];
	const s = chatStats(undefined, entries, 100_000, 1_000_000);
	const flat = (entries as unknown as { model: unknown[] }[]).flatMap((e) => e.model);
	assert.equal(s.contextTokens, estimateTokens(flat as never));
	assert.equal(s.contextTokens, 50_100);
});

test("chatStats carries the last response rate behind the footer tok/s", () => {
	const docs = { "pi.usage": { models: { "anthropic/claude-x": usage() } } };
	const entries = [{ model: [timedAssistant(212, 5000)] }] as unknown as StatsEntry[];
	const s = chatStats(docs, entries, 100_000, 1_000_000);
	assert.ok(s.outputTps !== null && Math.abs(s.outputTps - 42.4) < 1e-9, `outputTps ${s.outputTps}`);
	assert.equal(s.lastOutputTokens, 212);
	assert.equal(s.lastDurationMs, 5000);
});

test("formatTokens follows Pi's k/M formatting", () => {
	assert.equal(formatTokens(0), "0");
	assert.equal(formatTokens(999), "999");
	assert.equal(formatTokens(1234), "1.2k");
	assert.equal(formatTokens(12345), "12k");
	assert.equal(formatTokens(1234567), "1.2M");
	assert.equal(formatTokens(12345678), "12M");
});

test("formatTps uses one decimal under 10 tok/s and whole tok/s above it", () => {
	assert.equal(formatTps(0.94), "0.9");
	assert.equal(formatTps(9.94), "9.9");
	assert.equal(formatTps(10.4), "10");
	assert.equal(formatTps(59.6), "60");
	assert.equal(formatTps("12"), "12");
	for (const bad of [null, undefined, 0, -1, Number.NaN, Number.POSITIVE_INFINITY, "fast"]) {
		assert.equal(formatTps(bad), null, `tps ${String(bad)}`);
	}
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
	assert.match(shown.text, /1\.2k in/);
	assert.match(shown.text, /300 out/);
	assert.match(shown.text, /450 cache-r/);
	assert.match(shown.text, /120 cache-w/);
	// 450 / (1234+450+120) = 24.9%
	assert.match(shown.text, /hit 24\.9%/);
	assert.match(shown.text, /\$0\.420/);
	assert.match(shown.text, /ctx 6\.2%\/200k/);
	assert.doesNotMatch(shown.text, /↑|↓|\bR\d|\bW\d|\bCH\d/, "no cryptic tokens in the visible text");
	// Owner-requested D5 supersession for the visible footer only: abbreviated labels, plain words’ tooltip.
	assert.doesNotMatch(shown.text, /cached|cache stored|Cache hit|tokens\/s|Context/, "no long forms in the visible text");
	assert.match(shown.title, /Context ~12k of 200k limit/);
	assert.match(shown.title, /Cache read 450 \(24\.9% hit\) · written 120/);
	// No nudge thresholds in this payload: the % is shown with its max but coloured at no level.
	assert.equal(shown.contextLevel, null);
	assert.deepEqual(shown.segments.at(-2), { text: "6.2%" });
	assert.deepEqual(shown.segments.at(-1), { text: "/200k" });
	assert.match(shown.title, /Context ~12k of 200k limit \(model window 1\.0M\)/);
	assert.match(shown.title, /Input 1,234/);
	assert.match(shown.title, /Cost \$0\.420/);
	assert.doesNotMatch(shown.text, /tok\/s/, "no rate segment without a completed-response rate");
	assert.doesNotMatch(shown.title, /Last response/);
});

test("chatStatsText appends tok/s after cost and explains it in the tooltip", () => {
	const shown = chatStatsText({
		input: 1000, output: 212, cacheRead: 0, cacheWrite: 0, costUsd: 0.01,
		contextTokens: 50_000, contextLimit: 100_000, contextWindow: 1_000_000,
		outputTps: 42.4, lastOutputTokens: 212, lastDurationMs: 5000,
	});
	assert.ok(shown);
	assert.match(shown.text, /\$0\.010 42 tok\/s ctx 50\.0%\/100k/);
	assert.match(shown.title, /Last response 212 tok in 5\.0s · 42 tok\/s/);
});

test("chatStatsText keeps a bare tok/s tooltip when the detail fields are absent", () => {
	const shown = chatStatsText({
		input: 1000, output: 100, cacheRead: 0, cacheWrite: 0, costUsd: 0,
		contextTokens: null, contextLimit: 100_000, contextWindow: 0, outputTps: 12.2,
	});
	assert.ok(shown);
	assert.match(shown.text, /12 tok\/s$/);
	assert.match(shown.title, /Last response 12 tok\/s$/);
});

test("chatStatsText shows nothing until there is usage or context", () => {
	assert.equal(chatStatsText(null), null);
	assert.equal(chatStatsText(undefined), null);
	assert.equal(chatStatsText({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0, contextTokens: null, contextLimit: 100_000, contextWindow: 0 }), null);
	const onlyCtx = chatStatsText({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0, contextTokens: 5000, contextLimit: 100_000, contextWindow: 0 });
	assert.equal(onlyCtx?.text, "ctx 5.0%/100k");
});

test("contextLevel follows the nudge thresholds in the payload, boundaries included", () => {
	const at = (contextTokens: number, nudgeGentle: number, nudgeEmergency: number) => ({ contextTokens, contextLimit: 100_000, nudgeGentle, nudgeEmergency });
	assert.equal(contextLevel(at(55_000, 0.5, 0.9)), "gentle", "below the default 0.8 gentle level, but at this payload's gentle level");
	assert.equal(contextLevel(at(70_000, 0.8, 0.95)), "ok", "below this payload's raised gentle level");
	assert.equal(contextLevel(at(92_000, 0.6, 0.9)), "emergency");
	assert.equal(contextLevel(at(80_000, 0.8, 0.9)), "gentle", "at the gentle level is gentle, like nudgeText");
	assert.equal(contextLevel(at(90_000, 0.8, 0.9)), "emergency", "at the emergency level is emergency, like nudgeText");
	assert.equal(contextLevel(at(79_999, 0.8, 0.9)), "ok");
});

test("contextLevel is null without usable thresholds or context (no colour guessed)", () => {
	assert.equal(contextLevel({ contextTokens: 90_000, contextLimit: 100_000 }), null);
	assert.equal(contextLevel({ contextTokens: 90_000, contextLimit: 100_000, nudgeGentle: 0.9, nudgeEmergency: 0.6 }), null, "reversed thresholds");
	assert.equal(contextLevel({ contextTokens: 90_000, contextLimit: 100_000, nudgeGentle: 0, nudgeEmergency: 0.9 }), null);
	assert.equal(contextLevel({ contextTokens: null, contextLimit: 100_000, nudgeGentle: 0.8, nudgeEmergency: 0.9 }), null);
	assert.equal(contextLevel(null), null);
});

test("chatStatsText colours only the percentage segment, by the payload's nudge level", () => {
	const base = { input: 1000, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0, contextLimit: 100_000, contextWindow: 0, nudgeGentle: 0.5, nudgeEmergency: 0.9 };
	const gentle = chatStatsText({ ...base, contextTokens: 70_000 });
	assert.ok(gentle);
	assert.equal(gentle.contextLevel, "gentle");
	assert.equal(gentle.contextPercent, "70.0%");
	assert.match(gentle.text, /ctx 70\.0%\/100k$/);
	assert.deepEqual(gentle.segments.find((seg: { level?: string }) => seg.level), { text: "70.0%", level: "gentle" }, "level stays on the %-only segment, so only it is coloured");
	assert.deepEqual(gentle.segments.at(-3), { text: "ctx " }, "the plain ctx word is the preceding, unlevelled segment");
	assert.deepEqual(gentle.segments.at(-1), { text: "/100k" }, "the max sits next to the %, itself uncoloured");
	const emergency = chatStatsText({ ...base, contextTokens: 95_000 });
	assert.equal(emergency?.contextLevel, "emergency");
	assert.deepEqual(emergency?.segments.find((seg: { level?: string }) => seg.level), { text: "95.0%", level: "emergency" });
	const ok = chatStatsText({ ...base, contextTokens: 40_000 });
	assert.equal(ok?.contextLevel, "ok");
});

test("chatStats passes the enforcement lock through, null when unlocked (TOOL-LOSS Card 3)", () => {
	const locked = chatStats(undefined, [], 10000, 0, { stopped: true, fallbackRequested: true, restrictedRequests: 7 });
	assert.deepEqual(locked.enforcement, { locked: true, stopped: true, fallbackRequested: true, restrictedRequests: 7 });
	assert.equal(chatStats(undefined, [], 10000, 0).enforcement, null);
});

test("enforcementNotice names the lock, stopped variant included (TOOL-LOSS Card 4)", () => {
	assert.equal(enforcementNotice(null), null);
	assert.equal(enforcementNotice({}), null);
	assert.equal(enforcementNotice({ enforcement: null }), null);
	const n = enforcementNotice({ enforcement: { locked: true, stopped: false, fallbackRequested: false, restrictedRequests: 3 } });
	assert.match(n?.text ?? "", /folding tools/);
	assert.equal(n?.stopped, false);
	const s = enforcementNotice({ enforcement: { locked: true, stopped: true, fallbackRequested: true, restrictedRequests: 12 } });
	assert.match(s?.text ?? "", /stopped/);
	assert.equal(s?.stopped, true);
});

test("wiring: span in the actions row, view handler, server payload and PUBLIC_FILES", () => {
	const html = readFileSync(join(process.cwd(), "public/index.html"), "utf8");
	const css = readFileSync(join(process.cwd(), "public/app.css"), "utf8");
	assert.match(html, /id="chatstats"/);
	assert.match(html, /id="enforcement-notice"/, "TOOL-LOSS Card 4: locked notice span in the actions row");
	assert.match(css, /#chatstats \.ctxpct-gentle \{ color: var\(--call-fg\)/);
	assert.match(css, /#chatstats \.ctxpct-emergency \{ color: var\(--error-fg\)/);
	assert.match(css, /#enforcement-notice \{ color: var\(--error-fg\)/);
	const app = readFileSync(join(process.cwd(), "public/app.js"), "utf8");
	// PR7-2 flip (same-strength): view modules moved to public/views/; app.js spec is ./views/<name>.js.
	assert.match(app, /views\/chat-stats-view\.js/);
	assert.match(app, /showChatStats\(msg\.stats, msg\.conversationId\)/, "stats render threads the view conversationId (TOOL-LOSS reviewer finding 4)");
	assert.match(app, /showEnforcementNotice\(stats, conversationId\)/, "app.js renders the locked notice from stats with the chat id");
	assert.match(app, /chatId: conversationId/, "Unlock sends the rendered chat's id, not socket.active");
	assert.match(app, /type: "enforcement\.unlock"/, "the notice Unlock button sends enforcement.unlock");
	assert.match(app, /ctxpct-\$\{seg\.level\}/, "app.js gives the pct span its level class");
	assert.match(app, /dataset\.contextLevel = seg\.level/);
	assert.match(app, /replaceChildren\(\)/, "app.js rebuilds the footer from segments instead of textContent");
	const server = readFileSync(join(process.cwd(), "src/server.ts"), "utf8");
	// PR7-1 flip: PUBLIC_FILES is built from disk at startup; served-ness is pinned behaviourally in tests/static-files.test.ts (same-strength central coverage).
	// Duplicated literal collapsed to single buildViewPayload: one stats pin for the shared builder.
	assert.equal(server.split("stats: statsFor(value)").length - 1, 1, "the shared view builder computes stats exactly once");
	assert.match(server, /enforcement\.stateFor\(Number\(conv\.id\)\)/, "server stats pass the enforcement registry state");
	// The thresholds are linked, not copied: chat-stats.ts imports the nudge constants and the browser
	// view classifies against the payload values, with no threshold numbers hardcoded in the view.
	const stats = readFileSync(join(process.cwd(), "src/chats/chat-stats.ts"), "utf8");
	// PR6 flip (same-strength): chat-stats.ts in src/chats/, nudge in src/extensions/billion-context/.
	assert.match(stats, /import \{ EMERGENCY_AT, GENTLE_AT, estimateTokens \} from "\.\.\/extensions\/billion-context\/nudge\.js"/);
	assert.match(stats, /nudgeGentle: GENTLE_AT/);
	assert.match(stats, /nudgeEmergency: EMERGENCY_AT/);
	const view = readFileSync(join(process.cwd(), "public/views/chat-stats-view.js"), "utf8");
	assert.doesNotMatch(view, /0\.6|0\.85/, "no nudge threshold numbers hardcoded in the browser view");
});
