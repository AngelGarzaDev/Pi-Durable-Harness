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
import { searchEntries, formatHits, retrieveEntryText } from "../src/extensions/billion-context/search.ts";
import { estimateTokens, nudgeText, EMERGENCY_AT, GENTLE_AT, tagMessageRefs, elideLargeToolResults, emergencyTruncate } from "../src/extensions/billion-context/nudge.ts";
import { billionContextExtension } from "../src/extensions/billion-context/extension.ts";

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

test("search indexes fold summaries: a word that only exists in the summary finds the fold at its first ref", () => {
	const entries = [
		msg(1, "pi.user", "user", "alpha topic opener"),
		msg(2, "pi.assistant", "assistant", "beta reply"),
		{
			id: 3,
			conversationId: 1,
			kind: "bc.fold",
			data: { startRef: "m00001", endRef: "m00002", summary: "distilled notes on quokka husbandry", refs: ["m00001", "m00002"] },
			edits: [{ target: 1, action: "replace", messages: [] }, { target: 2, action: "omit" }],
		} as unknown as EntryRecord,
	];
	const hits = searchEntries(entries, "quokka");
	assert.equal(hits[0]!.ref, "m00001");
	assert.equal(hits[0]!.folded, "m00001–m00002");
	assert.match(hits[0]!.snippet, /quokka/);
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

const cloneMsg = (e: EntryRecord): any => JSON.parse(JSON.stringify(e.model![0]));

test("P0c: user/assistant text messages get stable ref tags; tool results and tool-call-only messages stay untouched", () => {
	const entries = [
		msg(1, "pi.user", "user", "hello there"),
		msg(2, "pi.assistant", "assistant", "an answer"),
		{ id: 3, conversationId: 1, kind: "pi.assistant", model: [{ role: "assistant", content: [{ type: "toolCall", id: "t1", name: "bash", arguments: {} }], timestamp: 0 }] } as unknown as EntryRecord,
		{ id: 4, conversationId: 1, kind: "pi.tool", model: [{ role: "toolResult", toolCallId: "t1", toolName: "bash", content: [{ type: "text", text: "out" }], timestamp: 0 }] } as unknown as EntryRecord,
	];
	const messages = entries.map(cloneMsg);
	const tagged: any[] = tagMessageRefs(messages, entries) as any[];
	assert.ok(tagged[0].content[0].text.startsWith('<acp ref="m00001"/>'), "user tagged m00001");
	assert.ok(tagged[1].content[0].text.startsWith('<acp ref="m00002"/>'), "assistant tagged m00002");
	assert.deepEqual(tagged[2], messages[2], "tool-call-only assistant untouched");
	assert.deepEqual(tagged[3], messages[3], "tool result untouched by tagging");
	const twice: any[] = tagMessageRefs(tagged, entries) as any[];
	assert.equal(twice[0].content[0].text.split("<acp ref=").length - 1, 1, "no double tag on a second pass");
});

test("P0c: tagging aligns by entry after a fold (later messages keep their true refs)", () => {
	const entries = [msg(1, "pi.user", "user", "folded away"), msg(2, "pi.assistant", "assistant", "also folded"), msg(3, "pi.user", "user", "current turn")];
	const tagged: any[] = tagMessageRefs([cloneMsg(entries[2]!)], entries) as any[];
	assert.ok(tagged[0].content[0].text.startsWith('<acp ref="m00003"/>'), "current turn is m00003, not renumbered");
});

test("P0c: an identical visible duplicate tags as itself, not its folded twin (review fix)", () => {
	const entries = [
		msg(1, "pi.user", "user", "same words"),
		{ id: 2, conversationId: 1, kind: "bc.fold", data: { startRef: "m00001", endRef: "m00001", summary: "s", refs: ["m00001"] } } as unknown as EntryRecord,
		msg(3, "pi.user", "user", "same words"),
	];
	const tagged: any[] = tagMessageRefs([cloneMsg(entries[2]!)], entries) as any[];
	assert.ok(tagged[0].content[0].text.startsWith('<acp ref="m00002"/>'), "visible copy is m00002, not folded m00001");
});

test("P1e: large tool results elide to an acp_retrieve placeholder; acp_retrieve reads them back; retrieve results are exempt", () => {
	const big = "x".repeat(13000);
	const mk = (toolName: string) => [{ id: 1, conversationId: 1, kind: "pi.tool", model: [{ role: "toolResult", toolCallId: "t1", toolName, content: [{ type: "text", text: big }], timestamp: 0 }] } as unknown as EntryRecord];
	const bash = mk("bash");
	const elided: any[] = elideLargeToolResults([cloneMsg(bash[0]!)], bash) as any[];
	assert.ok(elided[0].content[0].text.includes('acp_retrieve(ref: "m00001")'), "placeholder names the retrieve call");
	assert.ok(elided[0].content[0].text.includes("13000 chars"));
	assert.ok(!elided[0].content[0].text.includes("x".repeat(100)), "bulk gone from the request view");
	assert.equal(retrieveEntryText(bash, "m00001")!.text.length, 13000, "retrieve returns the original text");
	assert.equal(retrieveEntryText(bash, "m00099"), undefined);
	assert.equal(retrieveEntryText(bash, "m00001", 5000)!.truncated, true, "first page reports truncation");
	const page2 = retrieveEntryText(bash, "m00001", 5000, 12000)!;
	assert.equal(page2.text.length, 1000, "offset pages past the cap");
	assert.equal(page2.truncated, false, "second page reaches the end");
	assert.equal(page2.offset, 12000, "page offset is reported");
	const own = mk("acp_retrieve");
	const kept: any[] = elideLargeToolResults([cloneMsg(own[0]!)], own) as any[];
	assert.equal(kept[0].content[0].text.length, 13000, "acp_retrieve results are never re-elided");
});

test("P1c valve: emergency truncation fires only at/over the limit and spares the newest messages", () => {
	const entries = Array.from({ length: 12 }, (_, i) => msg(i + 1, "pi.user", "user", `${i}:` + "x".repeat(5000)));
	const messages = entries.map(cloneMsg);
	const calm: any[] = emergencyTruncate(messages, entries, 10_000_000) as any[];
	assert.ok(!JSON.stringify(calm).includes("Emergency truncation"), "under the limit nothing is truncated");
	const out: any[] = emergencyTruncate(messages, entries, 10000) as any[];
	assert.ok(out[0].content[0].text.includes("Emergency truncation"), "oldest bulky message elided");
	assert.ok(out[0].content[0].text.includes("m00001"));
	assert.ok(out[11].content[0].text.includes("x".repeat(100)), "newest message untouched");
});

test("P1c valve: stops eliding once under the limit (review fix)", () => {
	const entries = Array.from({ length: 10 }, (_, i) => msg(i + 1, "pi.user", "user", `${i}:` + "x".repeat(5000)));
	const messages = entries.map(cloneMsg);
	const limit = estimateTokens(messages) - 100;
	const out: any[] = emergencyTruncate(messages, entries, limit) as any[];
	assert.ok(out[0].content[0].text.includes("Emergency truncation"), "oldest candidate elided first");
	assert.ok(out[1].content[0].text.includes("x".repeat(100)), "stops once under the limit — second candidate untouched");
});

test("P1c valve: acp_retrieve results are exempt from emergency truncation (review fix)", () => {
	const retrieveEntry = { id: 1, conversationId: 1, kind: "pi.tool", model: [{ role: "toolResult", toolCallId: "t1", toolName: "acp_retrieve", content: [{ type: "text", text: "r".repeat(6000) }], timestamp: 0 }] } as unknown as EntryRecord;
	const rest = Array.from({ length: 9 }, (_, i) => msg(i + 2, "pi.user", "user", `${i}:` + "x".repeat(6000)));
	const entries = [retrieveEntry, ...rest];
	const messages = entries.map(cloneMsg);
	const limit = estimateTokens(messages) - 100;
	const out: any[] = emergencyTruncate(messages, entries, limit) as any[];
	assert.equal(out[0].content[0].text.length, 6000, "retrieve result exempt from the valve");
	assert.ok(out[1].content[0].text.includes("Emergency truncation"), "next oldest candidate elided instead");
});

test("P1c valve: a tool-call message is never elided (its result would be orphaned)", () => {
	const callEntry = { id: 1, conversationId: 1, kind: "pi.assistant", model: [{ role: "assistant", content: [{ type: "toolCall", id: "t1", name: "write", arguments: { content: "x".repeat(6000) } }], timestamp: 0 }] } as unknown as EntryRecord;
	const resultEntry = { id: 2, conversationId: 1, kind: "pi.tool", model: [{ role: "toolResult", toolCallId: "t1", toolName: "write", content: [{ type: "text", text: "done" }], timestamp: 0 }] } as unknown as EntryRecord;
	const rest = Array.from({ length: 9 }, (_, i) => msg(i + 3, "pi.user", "user", `${i}:` + "y".repeat(6000)));
	const entries = [callEntry, resultEntry, ...rest];
	const messages = entries.map(cloneMsg);
	const limit = estimateTokens(messages) - 100;
	const out: any[] = emergencyTruncate(messages, entries, limit) as any[];
	assert.equal(out[0].content[0].type, "toolCall", "tool-call block survives the valve");
	assert.equal(out[0].content[0].arguments.content.length, 6000, "call arguments untouched");
	assert.equal(out[1].content[0].text, "done", "paired tool result untouched");
	assert.ok(out[2].content[0].text.includes("Emergency truncation"), "next oldest text candidate elided instead");
});

test("P0b: the extension installs a standing billion-context section", async () => {
	const ext = billionContextExtension() as any;
	assert.equal(ext.sections.length, 1);
	const text = await ext.sections[0].render({ conversationId: 1, agent: { tools: [] }, shown: {}, read: undefined }, undefined);
	assert.match(text, /compress finished ranges/);
	assert.match(text, /Never invent or extrapolate refs/);
	assert.match(text, /failed compress exchange is foldable/, "standing section states the failed-compress exception");
});
