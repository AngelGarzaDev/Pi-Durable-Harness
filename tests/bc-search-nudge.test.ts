// billion-context BC7: search_context ranking (pure) and the automatic nudge (thresholds, and what the model receives).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRegistry, Harness, type EntryRecord } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { searchEntries, formatHits } from "../src/billion-context/search.ts";
import { estimateTokens, nudgeText, EMERGENCY_AT, GENTLE_AT } from "../src/billion-context/nudge.ts";
import { billionContextExtension } from "../src/billion-context/extension.ts";

function msg(id: number, kind: string, role: "user" | "assistant", text: string): EntryRecord {
	return { id, conversationId: 1, kind, model: [{ role, content: [{ type: "text", text }], timestamp: 0 }] } as unknown as EntryRecord;
}

test("search finds the entry that mentions the query, by stemmed words, and ranks the best match first", () => {
	const entries = [
		msg(1, "pi.user", "user", "How do I configure the Redis cache timeout?"),
		msg(2, "pi.assistant", "assistant", "Set cache timeouts in the config file."),
		msg(3, "pi.user", "user", "What is the weather in Lisbon?"),
	];
	const hits = searchEntries(entries, "cache timeouts");
	assert.deepEqual(hits.map((h) => h.ref), ["m00002", "m00001"]);
	assert.equal(searchEntries(entries, "lisbon")[0]!.ref, "m00003");
	assert.match(formatHits(hits), /^m00002: /);
});

test("search reports nothing for an empty query and for words that appear nowhere", () => {
	const entries = [msg(1, "pi.user", "user", "hello there")];
	assert.deepEqual(searchEntries(entries, "   "), []);
	assert.equal(formatHits(searchEntries(entries, "zebra")), "No matches.");
});

test("search still finds folded originals and says which fold holds them", () => {
	const entries = [
		msg(1, "pi.user", "user", "the password rotation policy is ninety days"),
		msg(2, "pi.assistant", "assistant", "noted"),
		{
			id: 3,
			conversationId: 1,
			kind: "bc.fold",
			data: { startRef: "m00001", endRef: "m00002", summary: "policy summary", refs: ["m00001", "m00002"] },
			edits: [{ target: 1, action: "replace", messages: [] }, { target: 2, action: "omit" }],
		} as unknown as EntryRecord,
	];
	const hits = searchEntries(entries, "rotation policy");
	assert.equal(hits[0]!.ref, "m00001");
	assert.equal(hits[0]!.folded, "m00001–m00002");
	assert.match(formatHits(hits), /folded in m00001–m00002, decompress to read/);
});

test("nudge: nothing below the gentle threshold, a gentle note at it, an emergency note near the limit", () => {
	const limit = 1000;
	assert.equal(nudgeText(GENTLE_AT * limit - 1, limit), undefined);
	assert.match(nudgeText(GENTLE_AT * limit, limit) ?? "", /filling up/);
	assert.match(nudgeText(EMERGENCY_AT * limit, limit) ?? "", /nearly full/);
});

test("estimateTokens grows with the size of the messages", () => {
	const small = estimateTokens([{ role: "user", content: [{ type: "text", text: "hi" }], timestamp: 0 }] as never);
	const big = estimateTokens([{ role: "user", content: [{ type: "text", text: "x".repeat(4000) }], timestamp: 0 }] as never);
	assert.ok(big > small * 10);
});

test("estimateTokens anchors on the newest assistant usage (the footer estimator's accuracy), plus trailing content", () => {
	// Provider-reported usage (input+cache+output = 1100) is real context size incl. system/tools; a trailing
	// user message of 350 chars adds pi-ai's estimate of 350/3.5 = 100. The old JSON/4 count of the same
	// messages would be far off (it counts serialised metadata/escapes and misses system/tools).
	const usage = { input: 1000, output: 100, cacheRead: 0, cacheWrite: 0, totalTokens: 1100, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
	const assistant = { role: "assistant", content: [{ type: "text", text: "ok" }], api: "anthropic-messages", provider: "anthropic", model: "test", usage, stopReason: "stop", timestamp: 1000 };
	const trailing = { role: "user", content: [{ type: "text", text: "x".repeat(350) }], timestamp: 2000 };
	assert.equal(estimateTokens([assistant, trailing] as never), 1200);
	// Without any usage anchor, pi-ai sums message contents: 3500 chars / 3.5 = 1000, whatever the JSON overhead is.
	assert.equal(estimateTokens([{ role: "user", content: [{ type: "text", text: "x".repeat(3500) }], timestamp: 0 }] as never), 1000);
});

test("with a small context limit the model's next request carries the nudge; the transcript does not", async () => {
	const dir = mkdtempSync(join(tmpdir(), "pdw-bc-nudge-"));
	const faux = fauxProvider();
	const models = createModels();
	models.setProvider(faux.provider);
	const registry = createRegistry();
	registry.install(billionContextExtension({ contextLimit: () => 200 }));
	const storage = await openNodeSqliteStorage(join(dir, "s.sqlite"));
	const harness = await Harness.open(storage, { models, registry }, BACKGROUND_CONTEXT);
	harness.resume();
	const model = faux.getModel();
	const conv = await harness.root(BACKGROUND_CONTEXT, { agent: { model: { provider: model.provider, modelId: model.id } } });
	const seen: string[] = [];
	faux.setResponses([
		(ctx: { messages: unknown[] }) => {
			seen.push(JSON.stringify(ctx.messages));
			return fauxAssistantMessage("ok");
		},
	]);
	const s = await conv.submit({ type: "input", content: "PADDING ".repeat(200) }, BACKGROUND_CONTEXT);
	await s.wait(BACKGROUND_CONTEXT);
	assert.match(seen[0]!, /\[billion-context\] The context looks nearly full \(estimated .*no provider usage sample yet/);
	const watch = await conv.watch(BACKGROUND_CONTEXT);
	watch.start(() => {});
	await new Promise((r) => setTimeout(r, 100));
	assert.equal(JSON.stringify(watch.value.entries).includes("[billion-context]"), false, "the nudge is not stored");
});

test("P1a nudge: phantom pressure (no usage anchor) never uses the emergency voice", () => {
	const t = nudgeText(950, 1000, { anchored: false });
	assert.ok(t?.includes("no provider usage sample"), t);
	assert.ok(t?.includes("Compress older ranges now"), t);
});

test("P1a nudge: gentle cadence suppresses right after a fold; emergency still fires", () => {
	assert.equal(nudgeText(850, 1000, { anchored: true, sinceFoldEntries: 2 }), undefined);
	assert.ok(nudgeText(850, 1000, { anchored: true, sinceFoldEntries: 9 })?.includes("filling up"));
	assert.ok(nudgeText(950, 1000, { anchored: true, sinceFoldEntries: 0 })?.includes("nearly full"));
});

test("P0b nudge: anchored emergency is percent-free/count-free and carries the suggestion", () => {
	const t = nudgeText(950, 1000, { anchored: true, suggestion: "m00001–m00010 (10 entries, ~100 tokens)" });
	assert.ok(t?.includes("Suggested next fold: m00001–m00010"), t);
	assert.ok(!t!.includes("950"), "no token counts in the emergency voice");
});

test("P0b: the extension installs a standing billion-context section", async () => {
	const ext = billionContextExtension() as any;
	assert.equal(ext.sections.length, 1);
	const text = await ext.sections[0].render({ conversationId: 1, agent: { tools: [] }, shown: {}, read: undefined }, undefined);
	assert.match(text, /compress finished ranges/);
	assert.match(text, /Never invent or extrapolate refs/);
});
