// Phase 4 header: pure context-ring / model-chip / elapsed / folder-label / usage-row helpers
// (public/views/header-view.js). Usage rows reuse chat-stats-view.js formatting and mirror chatStatsText's
// zero-omission guards; the Last response detail follows its tooltip precedent (see header-view.js).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CHAT_TABS, contextRing, modelChipText, formatElapsed, folderLabelText, isUnfiledFolder, usageRows } from "../public/views/header-view.js";

const NONE = { fraction: null, pctText: null, level: null };

test("CHAT_TABS lists the chat-panel tabs in display order", () => {
	assert.deepEqual(CHAT_TABS, ["options", "instructions", "schedules", "usage"]);
});

test("contextRing computes fraction, pctText and level, clamping over-limit fills to 1", () => {
	assert.deepEqual(contextRing({ contextTokens: 50_000, contextLimit: 100_000 }), { fraction: 0.5, pctText: "50.0%", level: "ok" });
	assert.deepEqual(contextRing({ contextTokens: 0, contextLimit: 100_000 }), { fraction: 0, pctText: "0.0%", level: "ok" });
	assert.deepEqual(contextRing({ contextTokens: 12_400, contextLimit: 200_000 }), { fraction: 0.062, pctText: "6.2%", level: "ok" });
	assert.deepEqual(contextRing({ contextTokens: 100_000, contextLimit: 100_000 }), { fraction: 1, pctText: "100.0%", level: "err" });
	assert.deepEqual(contextRing({ contextTokens: 150_000, contextLimit: 100_000 }), { fraction: 1, pctText: "100.0%", level: "err" }, "clamp >1 to a full ring");
});

test("contextRing boundaries: 0.6 is attn (0.599 ok), 0.9 is err (0.899 attn)", () => {
	assert.deepEqual(contextRing({ contextTokens: 59_900, contextLimit: 100_000 }), { fraction: 0.599, pctText: "59.9%", level: "ok" });
	assert.deepEqual(contextRing({ contextTokens: 60_000, contextLimit: 100_000 }), { fraction: 0.6, pctText: "60.0%", level: "attn" });
	assert.deepEqual(contextRing({ contextTokens: 89_900, contextLimit: 100_000 }), { fraction: 0.899, pctText: "89.9%", level: "attn" });
	assert.deepEqual(contextRing({ contextTokens: 90_000, contextLimit: 100_000 }), { fraction: 0.9, pctText: "90.0%", level: "err" });
});

test("contextRing is the null shape (never throws) for missing/garbage stats, limit or tokens", () => {
	const cases: Array<[string, unknown]> = [
		["null stats", null],
		["undefined stats", undefined],
		["string stats", "nope"],
		["number stats", 42],
		["array stats", []],
		["empty stats", {}],
		["missing limit", { contextTokens: 100 }],
		["zero limit", { contextTokens: 100, contextLimit: 0 }],
		["negative limit", { contextTokens: 100, contextLimit: -5 }],
		["NaN limit", { contextTokens: 100, contextLimit: Number.NaN }],
		["infinite limit", { contextTokens: 100, contextLimit: Number.POSITIVE_INFINITY }],
		["null limit", { contextTokens: 100, contextLimit: null }],
		["string limit", { contextTokens: 100, contextLimit: "100000" }],
		["missing tokens", { contextLimit: 100_000 }],
		["null tokens", { contextTokens: null, contextLimit: 100_000 }],
		["NaN tokens", { contextTokens: Number.NaN, contextLimit: 100_000 }],
		["infinite tokens", { contextTokens: Number.POSITIVE_INFINITY, contextLimit: 100_000 }],
		["negative tokens", { contextTokens: -1, contextLimit: 100_000 }],
		["string tokens", { contextTokens: "50000", contextLimit: 100_000 }],
	];
	for (const [name, stats] of cases) {
		assert.doesNotThrow(() => contextRing(stats), name);
		assert.deepEqual(contextRing(stats), NONE, name);
	}
});

test("modelChipText shows the per-chat level when present, provider ignored", () => {
	assert.equal(modelChipText({ provider: "anthropic", modelId: "claude-x" }, { level: "high", global: "medium" }), "claude-x · high");
	assert.equal(modelChipText({ modelId: "claude-x" }, { level: "high" }), "claude-x · high");
	assert.equal(
		modelChipText({ provider: "anthropic", modelId: "claude-x" }, { level: "high" }),
		modelChipText({ modelId: "claude-x" }, { level: "high" }),
		"provider never reaches the chip text",
	);
});

test("modelChipText falls back to Use default (global), defaulting to off without a global or thinking", () => {
	assert.equal(modelChipText({ modelId: "claude-x" }, { level: null, global: "medium" }), "claude-x · Use default (medium)");
	assert.equal(modelChipText({ modelId: "claude-x" }, { level: undefined, global: "medium" }), "claude-x · Use default (medium)");
	assert.equal(modelChipText({ modelId: "claude-x" }, { level: "", global: "medium" }), "claude-x · Use default (medium)", "empty-string level is no level");
	assert.equal(modelChipText({ modelId: "claude-x" }, { level: 3, global: "medium" }), "claude-x · Use default (medium)", "non-string level is no level");
	assert.equal(modelChipText({ modelId: "claude-x" }, { level: null }), "claude-x · Use default (off)");
	assert.equal(modelChipText({ modelId: "claude-x" }, { level: null, global: null }), "claude-x · Use default (off)");
	assert.equal(modelChipText({ modelId: "claude-x" }, {}), "claude-x · Use default (off)");
	assert.equal(modelChipText({ modelId: "claude-x" }, null), "claude-x · Use default (off)", "missing thinking entirely defaults to off");
	assert.equal(modelChipText({ modelId: "claude-x" }, undefined), "claude-x · Use default (off)");
	assert.equal(modelChipText({ modelId: "claude-x" }), "claude-x · Use default (off)");
});

test("modelChipText is null without a non-empty string modelId", () => {
	for (const model of [null, undefined, "claude-x", 42, {}, { provider: "anthropic" }, { modelId: "" }, { modelId: null }, { modelId: undefined }, { modelId: 123 }]) {
		assert.equal(modelChipText(model, { level: "high", global: "medium" }), null, `model ${JSON.stringify(model)}`);
	}
});

test("formatElapsed renders m:ss under an hour and h:mm:ss at or over it", () => {
	const cases: Array<[unknown, string]> = [
		[0, "0:00"],
		[-1, "0:00"],
		[-60_000, "0:00"],
		[Number.NaN, "0:00"],
		[Number.POSITIVE_INFINITY, "0:00"],
		["5000", "0:00"],
		[null, "0:00"],
		[undefined, "0:00"],
		[999, "0:00"],
		[1000, "0:01"],
		[59_000, "0:59"],
		[60_000, "1:00"],
		[61_000, "1:01"],
		[599_000, "9:59"],
		[3_599_000, "59:59"],
		[3_600_000, "1:00:00"],
		[3_660_000, "1:01:00"],
		[3_661_000, "1:01:01"],
		[36_000_000, "10:00:00"],
	];
	for (const [ms, expected] of cases) assert.equal(formatElapsed(ms), expected, `ms ${String(ms)}`);
});

test("formatElapsed floors to whole seconds", () => {
	assert.equal(formatElapsed(1999), "0:01");
	assert.equal(formatElapsed(59_999), "0:59");
	assert.equal(formatElapsed(61_999), "1:01");
	assert.equal(formatElapsed(3_661_999), "1:01:01");
});

test("folderLabelText maps chat-<digits> to Unfiled, passes real folders through, else null", () => {
	assert.equal(folderLabelText("chat-123"), "Unfiled");
	assert.equal(folderLabelText("chat-0"), "Unfiled");
	assert.equal(folderLabelText("chat-00123"), "Unfiled");
	assert.equal(folderLabelText("my-folder"), "my-folder");
	assert.equal(folderLabelText("chat-"), "chat-", "not chat-<digits>, shown as-is");
	assert.equal(folderLabelText("chat-12a"), "chat-12a");
	assert.equal(folderLabelText("Chat-12"), "Chat-12", "the rule is lowercase, like isUnfiledFolder in header-view.js");
	for (const folder of ["", null, undefined, 123, {}, []]) assert.equal(folderLabelText(folder), null, `folder ${JSON.stringify(folder)}`);
	// isUnfiledFolder is the single owner of the chat-<digits> rule (FO T2): app.js folderNote uses it
	// directly, so a real folder literally named "Unfiled" must NOT match (folderLabelText()=="Unfiled" would).
	assert.equal(isUnfiledFolder("chat-123"), true);
	assert.equal(isUnfiledFolder("chat-0"), true);
	assert.equal(isUnfiledFolder("my-folder"), false);
	assert.equal(isUnfiledFolder("Unfiled"), false, "a real folder named Unfiled is not an unfiled chat-N folder");
	assert.equal(isUnfiledFolder("chat-"), false);
	assert.equal(isUnfiledFolder("Chat-12"), false);
	for (const folder of ["", null, undefined, 123, {}, []]) assert.equal(isUnfiledFolder(folder), false, `folder ${JSON.stringify(folder)}`);
});

const fullStats = {
	input: 1234, output: 300, cacheRead: 450, cacheWrite: 120, costUsd: 0.42,
	contextTokens: 12_400, contextLimit: 200_000, contextWindow: 1_000_000,
	outputTps: 42.4, lastOutputTokens: 212, lastDurationMs: 5000,
};

test("usageRows renders the full-house rows exactly, in order", () => {
	assert.deepEqual(usageRows(fullStats), [
		{ label: "Context", value: "~12k of 200k · 6.2% · window 1.0M" },
		{ label: "Input", value: "1.2k" },
		{ label: "Output", value: "300" },
		{ label: "Cache read", value: "450 (24.9% hit)" },
		{ label: "Cache written", value: "120" },
		{ label: "Cost", value: "$0.420" },
		{ label: "Last response", value: "212 tok in 5.0s · 42 tok/s" },
	]);
});

test("usageRows is [] for null/garbage/all-zero stats", () => {
	assert.deepEqual(usageRows(null), []);
	assert.deepEqual(usageRows(undefined), []);
	assert.deepEqual(usageRows("nope"), []);
	assert.deepEqual(usageRows(42), []);
	assert.deepEqual(usageRows({}), []);
	assert.deepEqual(
		usageRows({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0, contextTokens: null, contextLimit: 100_000, contextWindow: 0, outputTps: null }),
		[],
		"all-zero with no context estimate, like chatStatsText's null case",
	);
	assert.deepEqual(
		usageRows({ input: "lots", output: Number.NaN, cacheRead: 0, cacheWrite: 0, costUsd: 0, contextTokens: Number.NaN, contextLimit: 100_000, contextWindow: 0, outputTps: null }),
		[],
	);
});

test("usageRows omits zero token/cost rows and the window suffix at 0, keeps a context-only row", () => {
	assert.deepEqual(
		usageRows({ input: 1000, output: 200, cacheRead: 0, cacheWrite: 0, costUsd: 0, contextTokens: null, contextLimit: 0, contextWindow: 0, outputTps: null }),
		[
			{ label: "Input", value: "1.0k" },
			{ label: "Output", value: "200" },
			{ label: "Cache read", value: "0 (0.0% hit)" },
		],
	);
	assert.deepEqual(
		usageRows({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0, contextTokens: 5000, contextLimit: 100_000, contextWindow: 0 }),
		[{ label: "Context", value: "~5.0k of 100k · 5.0%" }],
		"context alone still shows (chatStatsText's onlyCtx precedent), without the window suffix at 0",
	);
	assert.deepEqual(
		usageRows({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0, contextTokens: 5000, contextLimit: 100_000 }).find((r) => r.label === "Context"),
		{ label: "Context", value: "~5.0k of 100k · 5.0%" },
		"no window suffix when contextWindow is absent",
	);
});

test("usageRows cache suffix: hit % when cacheHitRate is non-null, absent when it is null or the row is omitted", () => {
	assert.deepEqual(usageRows(fullStats).find((r) => r.label === "Cache read"), { label: "Cache read", value: "450 (24.9% hit)" });
	// cacheHitRate's denominator is input+cacheRead+cacheWrite; a negative input cancelling the
	// cache read is the crafted shape that leaves a present Cache read row with a null hit rate.
	assert.deepEqual(usageRows({ input: -800, output: 0, cacheRead: 800, cacheWrite: 0, costUsd: 0, contextTokens: null, contextLimit: 0 }), [
		{ label: "Cache read", value: "800" },
	]);
	assert.deepEqual(usageRows({ input: 0, output: 0, cacheRead: 0, cacheWrite: 120, costUsd: 0, contextTokens: null, contextLimit: 0 }), [
		{ label: "Cache read", value: "0 (0.0% hit)" },
		{ label: "Cache written", value: "120" },
	], "cache read 0 with cache written still surfaces the 0.0% hit (footer precedent: hit is an independent part)");
});

test("usageRows has no Context row without a computable contextRing fill", () => {
	const labels = (stats: Record<string, unknown>) => usageRows(stats).map((r) => r.label);
	const base = { input: 1000, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0 };
	for (const stats of [
		{ ...base, contextTokens: 5000 },
		{ ...base, contextTokens: 5000, contextLimit: 0 },
		{ ...base, contextTokens: 5000, contextLimit: Number.NaN },
		{ ...base, contextTokens: 5000, contextLimit: Number.POSITIVE_INFINITY },
		{ ...base, contextTokens: 5000, contextLimit: "100000" },
		{ ...base, contextTokens: -1, contextLimit: 100_000 },
		{ ...base, contextTokens: Number.NaN, contextLimit: 100_000 },
		{ ...base, contextTokens: Number.POSITIVE_INFINITY, contextLimit: 100_000 },
		{ ...base, contextTokens: "5000", contextLimit: 100_000 },
		{ ...base, contextLimit: 100_000 },
	]) {
		assert.deepEqual(labels(stats), ["Input", "Cache read"], `stats ${JSON.stringify(stats)} (Cache read 0 surfaces its 0.0% hit)`);
	}
});

test("usageRows Last response is gated on formatTps; the detail needs both detail fields (chatStatsText tooltip precedent)", () => {
	assert.deepEqual(usageRows(fullStats).find((r) => r.label === "Last response"), { label: "Last response", value: "212 tok in 5.0s · 42 tok/s" });
	for (const outputTps of [null, undefined, 0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
		assert.deepEqual(
			usageRows({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0, contextTokens: null, contextLimit: 0, outputTps, lastOutputTokens: 212, lastDurationMs: 5000 }),
			[],
			`outputTps ${String(outputTps)}: no rate, no row, however complete the detail fields`,
		);
	}
	// chatStatsText shows a bare "Last response 12 tok/s" tooltip line whenever a rate exists; the
	// "N tok in Ts ·" detail is added only when both detail fields are positive. Mirrored here.
	assert.deepEqual(usageRows({ outputTps: 42.4, lastOutputTokens: 0, lastDurationMs: 0 }), [{ label: "Last response", value: "42 tok/s" }]);
	assert.deepEqual(usageRows({ outputTps: 42.4, lastOutputTokens: 212 }), [{ label: "Last response", value: "42 tok/s" }], "duration absent: bare row");
	assert.deepEqual(usageRows({ outputTps: 42.4, lastOutputTokens: 212, lastDurationMs: 0 }), [{ label: "Last response", value: "42 tok/s" }]);
	assert.deepEqual(usageRows({ outputTps: 42.4, lastDurationMs: 5000 }), [{ label: "Last response", value: "42 tok/s" }], "tokens absent: bare row");
});

test("header-view.js is served (PUBLIC_FILES), reuses chat-stats-view.js and stays DOM-free", () => {
	const root = join(import.meta.dirname, "..");
	const server = readFileSync(join(root, "src", "server.ts"), "utf8");
	// PR7-1 flip: PUBLIC_FILES is built from disk at startup; served-ness is pinned behaviourally in tests/static-files.test.ts (same-strength central coverage).
	const view = readFileSync(join(root, "public", "views", "header-view.js"), "utf8");
	assert.match(view, /from "\.\/chat-stats-view\.js"/, "token/rate formatting is imported, not duplicated");
	// The pin allows the word in the "· window …" Usage label (and the contextWindow field name);
	// it forbids DOM access: the document global, globalThis, or window used as an object.
	assert.doesNotMatch(view, /\bdocument\b|\bglobalThis\b|\bwindow\s*[.\[]/, "pure module: no DOM access");
});
