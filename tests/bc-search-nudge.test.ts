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
import { estimateTokens, nudgeText, EMERGENCY_AT, GENTLE_AT, tagMessageRefs, elideLargeToolResults, emergencyTruncate, dropUnpairedToolResults, scrubRawToolCallText, looksLikeRawToolCallText, billionContextHooks } from "../src/extensions/billion-context/nudge.ts";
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

test("BC-P3 nudge: gentle cadence is token-growth based and requires an adequate fold; emergency still fires", () => {
	// Replaces the P1a sinceFoldEntries<5 pins: entry-count cadence let microfolds reset gentle
	// pressure forever (the 429-microfold treadmill). Suppression now needs BOTH token growth
	// under the floor AND a non-stalled last fold.
	assert.equal(nudgeText(850, 1000, { anchored: true, sinceFoldTokens: 100, growthFloorTokens: 2000 }), undefined);
	assert.ok(nudgeText(850, 1000, { anchored: true, sinceFoldTokens: 3000, growthFloorTokens: 2000 })?.includes("filling up"));
	assert.ok(nudgeText(850, 1000, { anchored: true, sinceFoldTokens: 100, growthFloorTokens: 2000, lastFoldAdequate: false })?.includes("filling up"), "a stalled (inadequate) fold does not buy cadence silence");
	assert.ok(nudgeText(950, 1000, { anchored: true, sinceFoldTokens: 0 })?.includes("nearly full"));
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

test("OR2 pairing guard: a paired result passes untouched and an orphan result is dropped", () => {
	const call = { role: "assistant", stopReason: "toolUse", content: [{ type: "toolCall", id: "call_a|fc_1", name: "bash", arguments: {} }], timestamp: 0 } as any;
	const paired = { role: "toolResult", toolCallId: "call_a|fc_1", toolName: "bash", content: [{ type: "text", text: "done" }], isError: false, timestamp: 1 } as any;
	const orphan = { role: "toolResult", toolCallId: "call_missing|fc_9", toolName: "bash", content: [{ type: "text", text: "lost" }], isError: false, timestamp: 2 } as any;
	const user = { role: "user", content: [{ type: "text", text: "continue" }], timestamp: 3 } as any;
	const out: any[] = dropUnpairedToolResults([call, paired, orphan, user]) as any[];
	assert.deepEqual(out.map((m) => m.role), ["assistant", "toolResult", "user"], "orphan result dropped, everything else kept in order");
	assert.equal(out[1], paired, "paired result object passes through untouched");
});

test("OR2 pairing guard: bare/full Responses id divergence is rewritten to the call's exact id", () => {
	// The reported bricking shape: stored call `call_X|fc_Y`, stored result bare `call_X`.
	// Cross-model wire normalization renames only the call, so the bare output orphans (Meta 400
	// naming the bare call_X). Rewriting the result to the call's exact id makes both sides map
	// to the same wire call_id under any normalization.
	const call = { role: "assistant", stopReason: "toolUse", content: [{ type: "toolCall", id: "call_01a2888a791870e1a6d872a3e9c8203c|fc_item1", name: "bash", arguments: {} }], timestamp: 0 } as any;
	const bareResult = { role: "toolResult", toolCallId: "call_01a2888a791870e1a6d872a3e9c8203c", toolName: "bash", content: [{ type: "text", text: "done" }], isError: false, timestamp: 1 } as any;
	const out: any[] = dropUnpairedToolResults([call, bareResult]) as any[];
	assert.equal(out.length, 2, "prefix-matched result is kept, not dropped");
	assert.equal(out[1].toolCallId, "call_01a2888a791870e1a6d872a3e9c8203c|fc_item1", "result rewritten to the call's exact stored id");
	assert.equal(bareResult.toolCallId, "call_01a2888a791870e1a6d872a3e9c8203c", "input message not mutated");
	// Reverse direction: bare call, full stored result id.
	const bareCall = { role: "assistant", stopReason: "toolUse", content: [{ type: "toolCall", id: "call_b", name: "bash", arguments: {} }], timestamp: 0 } as any;
	const fullResult = { role: "toolResult", toolCallId: "call_b|fc_2", toolName: "bash", content: [{ type: "text", text: "done" }], isError: false, timestamp: 1 } as any;
	const out2: any[] = dropUnpairedToolResults([bareCall, fullResult]) as any[];
	assert.equal(out2[1].toolCallId, "call_b", "full-form result rewritten to the bare call id");
});

test("OR2 pairing guard: error/aborted assistants do not anchor results; early and duplicate results drop", () => {
	const errCall = { role: "assistant", stopReason: "error", content: [{ type: "toolCall", id: "call_e", name: "bash", arguments: {} }], timestamp: 0 } as any;
	const errResult = { role: "toolResult", toolCallId: "call_e", toolName: "bash", content: [{ type: "text", text: "done" }], isError: false, timestamp: 1 } as any;
	const out: any[] = dropUnpairedToolResults([errCall, errResult]) as any[];
	assert.deepEqual(out.map((m) => m.role), ["assistant"], "result paired only to a skipped (error) assistant is dropped; the assistant itself is left as-is");
	const call = { role: "assistant", stopReason: "toolUse", content: [{ type: "toolCall", id: "call_late", name: "bash", arguments: {} }], timestamp: 2 } as any;
	const early = { role: "toolResult", toolCallId: "call_late", toolName: "bash", content: [{ type: "text", text: "early" }], isError: false, timestamp: 1 } as any;
	const dup1 = { role: "toolResult", toolCallId: "call_late", toolName: "bash", content: [{ type: "text", text: "one" }], isError: false, timestamp: 3 } as any;
	const dup2 = { role: "toolResult", toolCallId: "call_late", toolName: "bash", content: [{ type: "text", text: "two" }], isError: false, timestamp: 4 } as any;
	const noId = { role: "toolResult", toolName: "bash", content: [{ type: "text", text: "noid" }], isError: false, timestamp: 5 } as any;
	const out2: any[] = dropUnpairedToolResults([early, call, dup1, dup2, noId]) as any[];
	assert.deepEqual(out2.map((m) => m.role), ["assistant", "toolResult"], "result before its call, the duplicate result, and the id-less result all drop");
	assert.equal(out2[1].content[0].text, "one", "first answer for the call is the one kept");
});

test("OR2 pairing guard (reviewer M1): shared call_id prefix queues by tool name and does not steal a sibling slot", () => {
	const call = (id: string, name: string) => ({ role: "assistant", stopReason: "toolUse", content: [{ type: "toolCall", id, name, arguments: {} }], timestamp: 0 } as any);
	const result = (toolCallId: string, toolName: string, text: string) => ({ role: "toolResult", toolCallId, toolName, content: [{ type: "text", text }], isError: false, timestamp: 1 } as any);
	// Parallel calls share the bare call_id but differ by item id and tool. A bare read result
	// must pair with the read call (rewritten to its exact id), leaving the bash call for its
	// own bare result — first-wins prefix mapping would misattribute both.
	const out: any[] = dropUnpairedToolResults([
		call("call_X|fc_1", "bash"), call("call_X|fc_2", "read"),
		result("call_X", "read", "file-body"), result("call_X", "bash", "shell-out"),
	]) as any[];
	assert.deepEqual(out.filter((m) => m.role === "toolResult").map((m) => m.toolCallId), ["call_X|fc_2", "call_X|fc_1"], "each bare result rewritten to the same-name call's exact id");
	// A prefix-only result naming a tool no queued call has is dropped, not misattributed.
	const out2: any[] = dropUnpairedToolResults([call("call_Y|fc_1", "bash"), result("call_Y|fc_999", "read", "wrong")]) as any[];
	assert.deepEqual(out2.map((m) => m.role), ["assistant"], "name-mismatched prefix-only result dropped");
});

test("OR2 pairing guard (reviewer lows): a user boundary fences late results; a reused call id in a later turn still pairs", () => {
	const call = (id: string, ts: number) => ({ role: "assistant", stopReason: "toolUse", content: [{ type: "toolCall", id, name: "bash", arguments: {} }], timestamp: ts } as any);
	const result = (toolCallId: string, text: string, ts: number) => ({ role: "toolResult", toolCallId, toolName: "bash", content: [{ type: "text", text }], isError: false, timestamp: ts } as any);
	const user = (text: string, ts: number) => ({ role: "user", content: [{ type: "text", text }], timestamp: ts } as any);
	const fenced: any[] = dropUnpairedToolResults([call("call_f", 0), user("interrupt", 1), result("call_f", "late", 2)]) as any[];
	assert.deepEqual(fenced.map((m) => m.role), ["assistant", "user"], "result arriving after an intervening user message dropped (pi-ai synthesizes at the boundary; keeping it would duplicate)");
	const reused: any[] = dropUnpairedToolResults([call("call_r", 0), result("call_r", "one", 1), user("again", 2), call("call_r", 3), result("call_r", "two", 4)]) as any[];
	assert.deepEqual(reused.filter((m) => m.role === "toolResult").map((m) => m.content[0].text), ["one", "two"], "same call id re-issued in a later turn pairs again");
});

test("OR2 hook wiring: a trailing orphan with no nudge parts still returns a replacement view", async () => {
	// Regression for the length-aware `changed` check: dropping the LAST message changes no
	// element identity by index, so without the length clause the hook returned undefined and
	// the orphan reached the provider — exactly the brick shape.
	const [reg] = billionContextHooks(() => undefined) as any[];
	const beforeRequest = reg.handlers.beforeRequest;
	const api: any = { conversationId: 1, entries: async () => ({ items: [], next: undefined }) };
	const call = { role: "assistant", stopReason: "toolUse", content: [{ type: "toolCall", id: "call_h", name: "bash", arguments: {} }], timestamp: 0 } as any;
	const orphan = { role: "toolResult", toolCallId: "call_gone", toolName: "bash", content: [{ type: "text", text: "lost" }], isError: false, timestamp: 1 } as any;
	const replaced: any = await beforeRequest({ messages: [call, orphan] }, api, {});
	assert.ok(replaced, "hook returns a replacement view even though no nudge/fold parts were added");
	assert.deepEqual(replaced.messages.map((m: any) => m.role), ["assistant"], "trailing orphan removed from the request view");
});

test("raw tool-call text guard: leaked atem XML and codemode-as-prose in assistant text are replaced in the view; transcript entries are untouched", () => {
	const leakedXml = `<atem:function_calls><atem:invoke name="codemode"><atem:parameter name="code">const r = await tools.bash({command:"ls"}); return r.output;</atem:parameter></atem:invoke></atem:function_calls>`;
	const leakedScript = "Serving done. Now the socket.\nconst r=await tools.bash({command:\"sed -n 1,12p x.js\"}); return r.output;";
	const quoted: [string, boolean][] = [
		[leakedXml, true],
		[leakedScript, true],
		["await tools.read({path:\"a.ts\"})", true],
		["Now: const r = await tools.bash({command:\"ls\"});", true],
		["return await tools.bash({command:\"ls\"});", true],
		["tools.bash({command:\"ls\"})", true],
		["Notes ```\n<atem:invoke name=\"bash\">ls", true],
		["<invoke name=\"bash\"><parameter name=\"command\">ls</parameter></invoke>", true],
		["<invoke name=\"bash\">ls", true],
		["Normal prose about tools.bash and codemode, nothing raw.", false],
		["Example:\n```ts\nconst r = await tools.bash({command:\"ls\"});\n```", false],
		["Call it like `const r = await tools.bash({command:\"ls\"})` in a script.", false],
		["<acp ref=\"m00001\"/>\nOrdinary assistant reply.", false],
	];
	for (const [text, expected] of quoted) assert.equal(looksLikeRawToolCallText(text), expected, `detector(${JSON.stringify(text.slice(0, 40))})`);

	const assistant = (content: any, ts: number) => ({ role: "assistant", content, timestamp: ts } as any);
	const user = (text: string, ts: number) => ({ role: "user", content: [{ type: "text", text }], timestamp: ts } as any);
	const result = (text: string, ts: number) => ({ role: "toolResult", toolCallId: "call_1", toolName: "codemode", content: [{ type: "text", text }], isError: false, timestamp: ts } as any);
	const callBlock = { type: "toolCall", id: "call_1", name: "codemode", arguments: { code: leakedScript } };
	const messages = [
		assistant([{ type: "text", text: leakedXml }], 0),
		assistant([{ type: "text", text: "I'll run it now." }, callBlock], 1),
		assistant("const r = await tools.bash({command:\"ls\"}); return r.output;", 2),
		user(leakedXml, 3),
		result("ok\n" + leakedScript, 4),
	];
	const entries = messages.map((m, i) => ({ id: `e${i}`, kind: "x", model: [m] } as any));
	const out: any[] = scrubRawToolCallText(messages, entries) as any[];
	assert.match(out[0].content[0].text, /Raw tool-call text elided/, "atem text block replaced");
	assert.match(out[0].content[0].text, /did not execute/, "placeholder says the attempt never ran");
	assert.match(out[0].content[0].text, /re-issue it as a proper tool call/, "placeholder tells the model how to recover");
	assert.equal(out[1].content[1], callBlock, "structured toolCall block untouched even when its code argument contains tools.bash");
	assert.equal(out[1].content[0].text, "I'll run it now.", "ordinary prose beside a real call untouched");
	assert.match(out[2].content, /Raw tool-call text elided/, "string-content assistant scrubbed");
	assert.equal(out[3], messages[3], "user message quoting raw syntax untouched");
	assert.equal(out[4], messages[4], "toolResult untouched");
	assert.equal((messages[0] as any).content[0].text, leakedXml, "input messages not mutated (view-only)");
});

test("raw tool-call text guard hook wiring: a leaked assistant text block reaches the provider scrubbed", async () => {
	const [reg] = billionContextHooks(() => undefined) as any[];
	const beforeRequest = reg.handlers.beforeRequest;
	const leaked = { role: "assistant", content: [{ type: "text", text: "<atem:invoke name=\"bash\">ls</atem:invoke>" }], timestamp: 0 } as any;
	const entry = { id: "e0", kind: "x", model: [leaked] } as any;
	const api: any = { conversationId: 1, entries: async () => ({ items: [entry], next: undefined }) };
	const replaced: any = await beforeRequest({ messages: [leaked] }, api, {});
	assert.ok(replaced, "hook returns a replacement view");
	const sent: string = replaced.messages[0].content.map((b: any) => b.text ?? "").join("\n");
	assert.doesNotMatch(sent, /atem:invoke/, "raw syntax does not reach the provider");
	assert.match(sent, /Raw tool-call text elided/, "placeholder reaches the provider instead");
	assert.match(sent, /acp_retrieve\(ref: "m00001"\)/, "placeholder names the matched entry ref so a false positive can read the original back");
});

test("bc-nudge diagnostics: decision logged once per band/decision change per chat; silent on repeats; no-limit logged once", async () => {
	const usage = (total: number) => ({ input: total, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: total, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } });
	const anchored = (total: number) => ({ role: "assistant", content: [{ type: "text", text: "ok" }], api: "anthropic-messages", provider: "anthropic", model: "test", usage: usage(total), stopReason: "stop", timestamp: 1000 } as any);
	const foldEntry: any = { id: 99, conversationId: 1, kind: "bc.fold", data: { startRef: "m00001", endRef: "m00002", summary: "s", refs: ["m00001", "m00002"] }, edits: [] };
	const logs: string[] = [];
	const origLog = console.log;
	console.log = (...args: unknown[]) => { logs.push(args.map(String).join(" ")); };
	try {
		const [reg] = billionContextHooks(() => 10000) as any[];
		let apiEntries: any[] = [];
		const api: any = { conversationId: 7, entries: async () => ({ items: apiEntries, next: undefined }) };
		const call = (total: number) => reg.handlers.beforeRequest({ messages: [anchored(total)] }, api, {});
		await call(5000);
		assert.deepEqual(logs, ["bc-nudge chat=7 band=below decision=below-threshold estTokens=5000 limit=10000 anchored=true"], "first below-threshold request logs once");
		await call(5000);
		assert.equal(logs.length, 1, "repeat same-band request stays silent");
		await call(8500);
		assert.equal(logs.at(-1), "bc-nudge chat=7 band=gentle decision=sent estTokens=8500 limit=10000 anchored=true", "gentle crossing logs sent");
		apiEntries = [foldEntry];
		await call(8500);
		assert.equal(logs.at(-1), "bc-nudge chat=7 band=gentle decision=suppressed-cadence estTokens=8500 limit=10000 anchored=true", "cadence suppression is a distinct logged decision");
		apiEntries = [];
		await call(9500);
		assert.equal(logs.at(-1), "bc-nudge chat=7 band=emergency decision=sent estTokens=9500 limit=10000 anchored=true", "emergency crossing logs sent");
		// Per-chat isolation on one hooks instance: a second chat logs its own first band, and
		// returning to chat 7 at the same band stays silent.
		const api8: any = { conversationId: 8, entries: async () => ({ items: [], next: undefined }) };
		await reg.handlers.beforeRequest({ messages: [anchored(5000)] }, api8, {});
		assert.equal(logs.at(-1), "bc-nudge chat=8 band=below decision=below-threshold estTokens=5000 limit=10000 anchored=true", "second chat on the same instance logs independently");
		const beforeRepeat = logs.length;
		await call(9500);
		assert.equal(logs.length, beforeRepeat, "chat 7 unchanged band still silent after interleaving");
		// No-limit chats: the exact silent-failure shape from the bug report must be visible once.
		const [regNoLimit] = billionContextHooks(() => undefined) as any[];
		const apiNoLimit: any = { conversationId: 9, entries: async () => ({ items: [], next: undefined }) };
		await regNoLimit.handlers.beforeRequest({ messages: [anchored(5000)] }, apiNoLimit, {});
		await regNoLimit.handlers.beforeRequest({ messages: [anchored(5000)] }, apiNoLimit, {});
		assert.deepEqual(logs.filter((l) => l.includes("chat=9")), ["bc-nudge chat=9 band=no-limit decision=disabled estTokens=none limit=none anchored=unknown"], "no-limit logged exactly once per chat");
	} finally {
		console.log = origLog;
	}
});

test("P0b: the extension installs a standing billion-context section", async () => {
	const ext = billionContextExtension() as any;
	assert.equal(ext.sections.length, 1);
	const text = await ext.sections[0].render({ conversationId: 1, agent: { tools: [] }, shown: {}, read: undefined }, undefined);
	assert.match(text, /compress finished ranges/);
	assert.match(text, /Never invent or extrapolate refs/);
	assert.match(text, /failed compress exchange is foldable/, "standing section states the failed-compress exception");
});
