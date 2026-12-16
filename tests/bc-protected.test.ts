// billion-context Card 3 + CA1/CA2: acp_rule and the newest 3 compress exchanges are protected
// (carved out of fold ranges, partners kept); older compress and failed compress exchanges fold.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRegistry, Harness, type EntryRecord } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { foldSpanKeptCount, planFold, protectedRefs } from "../src/extensions/billion-context/folds.ts";
import { ACP_RULE_TOOL_NAME, ACP_STATUS_TOOL_NAME, COMPRESS_TOOL_NAME, DECOMPRESS_TOOL_NAME } from "../src/extensions/billion-context/tools.ts";
import { billionContextExtension } from "../src/extensions/billion-context/extension.ts";

type Msg = Record<string, unknown>;
function entry(id: number, model: Msg[]): EntryRecord {
	return { id, conversationId: 1, kind: "pi.x", model } as unknown as EntryRecord;
}
const user = (id: number) => entry(id, [{ role: "user", content: "x", timestamp: 0 }]);
const answer = (id: number) => entry(id, [{ role: "assistant", content: [{ type: "text", text: "x" }], timestamp: 0 }]);
const call = (id: number, callId: string, name: string) =>
	entry(id, [{ role: "assistant", content: [{ type: "toolCall", id: callId, name, arguments: {} }], timestamp: 0 }]);
const result = (id: number, callId: string, name: string, isError: boolean) =>
	entry(id, [{ role: "toolResult", toolCallId: callId, toolName: name, isError, content: [{ type: "text", text: "r" }], timestamp: 0 }]);
const burst = (id: number, calls: [string, string][]) =>
	entry(id, [{ role: "assistant", content: calls.map(([cid, name]) => ({ type: "toolCall", id: cid, name, arguments: {} })), timestamp: 0 }]);

test("CA2: a protected compress pair inside a range is carved out; the rest folds around it", () => {
	const entries = [user(1), call(2, "c1", "compress"), result(3, "c1", "compress", false), user(4)];
	assert.deepEqual([...protectedRefs(entries)].sort(), ["m00002", "m00003"]);
	const plan = planFold(entries, "m00001", "m00004", "s");
	assert.equal(plan.ok, true);
	if (plan.ok) {
		assert.deepEqual(plan.refs, ["m00001", "m00004"], "only the non-protected entries fold");
		assert.deepEqual(
			plan.draft.edits?.map((e) => e.target),
			[1, 4],
			"protected entries get no edit and stay visible verbatim",
		);
		const summaryText = (plan.draft.edits?.find((e) => e.action === "replace")?.messages?.[0] as { content?: { text?: string }[] })?.content?.[0]?.text ?? "";
		assert.ok(summaryText.includes("(2 entries; 2 kept entries inside the span)"), `fold suffix discloses the carved gap: ${summaryText}`);
	}
});

test("foldSpanKeptCount: contiguous/single/unparseable spans keep 0, middle gaps count", () => {
	assert.equal(foldSpanKeptCount([]), 0);
	assert.equal(foldSpanKeptCount(["m00001"]), 0);
	assert.equal(foldSpanKeptCount(["m00001", "m00002", "m00003"]), 0);
	assert.equal(foldSpanKeptCount(["m00001", "m00004"]), 2);
	assert.equal(foldSpanKeptCount(["nope", "m00004"]), 0, "unparseable refs do not guess");
	assert.equal(foldSpanKeptCount(["m00004", "m00001"]), 0, "reversed refs clamp to 0, never negative");
});

test("CA2: a range kept only by pair closure refuses with the generic all-kept error (no protected ref to name)", () => {
	// Burst entry holds an unprotected bash call plus a user message; its bash result sits just
	// outside the range, so pair closure keeps the burst entry (folding it would orphan the result)
	// even though nothing in the range is itself protected — the generic error branch.
	const burstLone = entry(2, [
		{ role: "assistant", content: [{ type: "toolCall", id: "b1", name: "bash", arguments: {} }], timestamp: 0 },
		{ role: "user", content: "x", timestamp: 0 },
	]);
	const entries = [user(1), burstLone, result(3, "b1", "bash", false)];
	const plan = planFold(entries, "m00002", "m00002", "s");
	assert.equal(plan.ok, false);
	if (!plan.ok) assert.match(plan.error, /every entry is protected, paired with a visible or protected entry, or sandwiched between a kept tool pair/);
});

test("a failed (isError) compress exchange is foldable", () => {
	const entries = [user(1), call(2, "c1", "compress"), result(3, "c1", "compress", true), user(4)];
	assert.equal(protectedRefs(entries).size, 0);
	assert.equal(planFold(entries, "m00001", "m00003", "s").ok, true);
});

test("acp_rule is protected on success and on error", () => {
	for (const isError of [false, true]) {
		const entries = [user(1), call(2, "r1", "acp_rule"), result(3, "r1", "acp_rule", isError), user(4)];
		assert.deepEqual([...protectedRefs(entries)].sort(), ["m00002", "m00003"], `isError=${isError}`);
		const plan = planFold(entries, "m00001", "m00004", "s");
		assert.equal(plan.ok, true, `acp_rule pair carved, not refused (isError=${isError})`);
		if (plan.ok) assert.deepEqual(plan.refs, ["m00001", "m00004"]);
	}
});

test("an unpaired compress/acp_rule call is protected (and carved from ranges)", () => {
	const entries = [user(1), call(2, "c1", "compress")];
	assert.deepEqual([...protectedRefs(entries)], ["m00002"]);
	const plan = planFold(entries, "m00001", "m00002", "s");
	assert.equal(plan.ok, true, "the user entry folds; the unpaired protected call is carved");
	if (plan.ok) assert.deepEqual(plan.refs, ["m00001"]);
});

test("boundary ranges that exclude the protected exchange are unaffected", () => {
	const entries = [user(1), answer(2), call(3, "c1", "compress"), result(4, "c1", "compress", false), user(5), answer(6)];
	assert.equal(planFold(entries, "m00001", "m00002", "before").ok, true, "range ending before the call");
	assert.equal(planFold(entries, "m00005", "m00006", "after").ok, true, "range starting after the result");
	assert.equal(planFold(entries, "m00001", "m00004", "incl").ok, true, "range including the exchange carves around it");
});

test("CA2: a parallel burst holding a protected call carves the entry AND its sibling result (pair closure)", () => {
	const entries = [user(1), burst(2, [["b1", "bash"], ["c1", "compress"]]), result(3, "b1", "bash", false), result(4, "c1", "compress", false), user(5)];
	const p = protectedRefs(entries);
	assert.ok(p.has("m00002") && p.has("m00004"), "call entry and compress result protected");
	assert.equal(p.has("m00003"), false, "the bash result alone is not itself protected");
	const plan = planFold(entries, "m00001", "m00004", "s");
	assert.equal(plan.ok, true, "range folds around the burst instead of refusing whole");
	if (plan.ok) {
		assert.deepEqual(plan.refs, ["m00001"], "bash result partner-kept with its kept call entry — never orphaned");
		assert.deepEqual(plan.draft.edits?.map((e) => e.target), [1]);
	}
});

test("a result-only range start still hits the existing tool-split error, not the protected error", () => {
	const entries = [user(1), call(2, "c1", "compress"), result(3, "c1", "compress", false), user(4)];
	const plan = planFold(entries, "m00003", "m00004", "s");
	assert.equal(plan.ok, false);
	if (!plan.ok) {
		assert.match(plan.error, /range starts at a tool result \(m00003\); include its tool call — start at m00002 instead/);
		assert.equal(plan.error.includes("cannot be folded"), false);
	}
});

test("a duplicated toolCallId cannot hide a protected exchange behind an unprotected one", () => {
	// Reviewer-confirmed hole in a per-id first-wins pairing: bash reuses the id, then a successful
	// compress reuses it again. Occurrence pairing (nearest unmatched preceding call) keeps both apart.
	const entries = [user(1), call(2, "dup", "bash"), result(3, "dup", "bash", false), call(4, "dup", "compress"), result(5, "dup", "compress", false), user(6)];
	assert.deepEqual([...protectedRefs(entries)].sort(), ["m00004", "m00005"], "only the compress occurrence is protected");
	const plan = planFold(entries, "m00001", "m00005", "s");
	assert.equal(plan.ok, true, "CA2: folds the bash pair and first user entry, carves the compress pair");
	if (plan.ok) assert.deepEqual(plan.refs, ["m00001", "m00002", "m00003"]);
	// Failed compress first, successful compress second, same id: second stays protected.
	const seq = [user(1), call(2, "dup", "compress"), result(3, "dup", "compress", true), call(4, "dup", "compress"), result(5, "dup", "compress", false), user(6)];
	assert.deepEqual([...protectedRefs(seq)].sort(), ["m00004", "m00005"]);
});

test("an orphan toolResult falls back to its own toolName", () => {
	const okEntries = [user(1), result(2, "gone", "compress", false)];
	assert.deepEqual([...protectedRefs(okEntries)], ["m00002"]);
	const errEntries = [user(1), result(2, "gone", "compress", true)];
	assert.equal(protectedRefs(errEntries).size, 0, "orphan failed compress result is not protected");
	const ruleEntries = [user(1), result(2, "gone", "acp_rule", true)];
	assert.deepEqual([...protectedRefs(ruleEntries)], ["m00002"], "orphan acp_rule result protected even on error");
});

test("CA1 aged compress: only the newest 3 compress exchanges stay protected; older ones fold", () => {
	// 5 successful compress pairs separated by user entries: m00002/03, 05/06, 08/09, 11/12, 14/15
	const entries: EntryRecord[] = [user(1)];
	for (let i = 1; i <= 5; i++) {
		entries.push(call(1 + i * 3 - 1, `c${i}`, "compress"), result(1 + i * 3, `c${i}`, "compress", false), user(1 + i * 3 + 1));
	}
	const p = protectedRefs(entries);
	assert.deepEqual(
		[...p].sort(),
		["m00008", "m00009", "m00011", "m00012", "m00014", "m00015"],
		"only the newest 3 pairs (c3-c5) are protected; c1/c2 aged out",
	);
	assert.equal(planFold(entries, "m00002", "m00003", "oldest pair").ok, true, "aged c1 pair folds");
	assert.equal(planFold(entries, "m00005", "m00006", "second pair").ok, true, "aged c2 pair folds");
	// Exactly 3 pairs: all still protected (CA2 carve makes a wider range fold around them,
	// but the pairs themselves are protected refs).
	const three = [user(1), call(2, "c1", "compress"), result(3, "c1", "compress", false), call(4, "c2", "compress"), result(5, "c2", "compress", false), call(6, "c3", "compress"), result(7, "c3", "compress", false)];
	assert.equal(protectedRefs(three).size, 6, "exactly 3 compress pairs are all protected");
	const four = [...three.slice(0, 7), call(8, "c4", "compress"), result(9, "c4", "compress", false)];
	assert.equal(protectedRefs(four).size, 6, "4 pairs: oldest aged out, 3 newest remain");
	assert.equal(protectedRefs(four).has("m00002"), false, "c1 call ref aged out at 4 pairs");
});

test("CA1 aging is outcome-blind: a failed compress consumes a newest-3 slot (upstream)", () => {
	const entries = [
		user(1),
		call(2, "c1", "compress"), result(3, "c1", "compress", false),
		call(4, "c2", "compress"), result(5, "c2", "compress", true),
		call(6, "c3", "compress"), result(7, "c3", "compress", false),
		call(8, "c4", "compress"), result(9, "c4", "compress", false),
	];
	const p = protectedRefs(entries);
	assert.equal(p.has("m00002"), false, "c1 aged out even though c2 failed (failed still took a slot)");
	assert.equal(p.has("m00004"), false, "failed c2 was never protected");
	assert.deepEqual([...p].sort(), ["m00006", "m00007", "m00008", "m00009"], "only c3+c4 protected");
});

test("CA1 aging: a repeated toolCallId refreshes recency (distinct-id window)", () => {
	const entries = [
		user(1),
		call(2, "dup", "compress"), result(3, "dup", "compress", false),
		call(4, "ca", "compress"), result(5, "ca", "compress", false),
		call(6, "cb", "compress"), result(7, "cb", "compress", false),
		call(8, "cc", "compress"), result(9, "cc", "compress", false),
		call(10, "dup", "compress"), result(11, "dup", "compress", false),
	];
	const p = protectedRefs(entries);
	assert.equal(p.has("m00004"), false, "ca aged out: dup refresh pushed it out of the newest 3 distinct ids");
	assert.ok(p.has("m00002") && p.has("m00010"), "both dup occurrences stay protected (id is recent)");
	assert.equal(p.size, 8, "dup x2 + cb + cc protected");
});

test("CA1 aging: acp_rule never ages", () => {
	const entries: EntryRecord[] = [user(1)];
	for (let i = 1; i <= 4; i++) entries.push(call(1 + i * 2, `r${i}`, "acp_rule"), result(1 + i * 2 + 1, `r${i}`, "acp_rule", false));
	assert.equal(protectedRefs(entries).size, 8, "all 4 acp_rule pairs stay protected");
});

test("CA1 aging: an aged compress in a burst entry no longer traps the sibling result", () => {
	// Oldest compress (aged once 3 newer exist) shares its entry with a bash call.
	const entries = [
		user(1),
		burst(2, [["b1", "bash"], ["old", "compress"]]), result(3, "b1", "bash", false), result(4, "old", "compress", false),
		call(5, "c2", "compress"), result(6, "c2", "compress", false),
		call(7, "c3", "compress"), result(8, "c3", "compress", false),
		call(9, "c4", "compress"), result(10, "c4", "compress", false),
	];
	const p = protectedRefs(entries);
	assert.equal(p.has("m00002"), false, "burst entry unprotected once its compress aged out");
	assert.equal(p.has("m00003"), false, "bash result unprotected");
	assert.equal(p.has("m00004"), false, "aged compress result unprotected");
	assert.equal(planFold(entries, "m00002", "m00004", "burst").ok, true, "the whole aged burst folds");
});

test("CA2: a range with nothing foldable refuses, naming the protected ref", () => {
	const entries = [user(1), call(2, "c1", "compress"), result(3, "c1", "compress", false), user(4)];
	const plan = planFold(entries, "m00002", "m00003", "s");
	assert.equal(plan.ok, false);
	if (!plan.ok) {
		assert.match(plan.error, /range m00002–m00003 has no foldable entries/);
		assert.match(plan.error, /protected m00002 \(compress exchange\)/);
		assert.match(plan.error, /cannot be folded/);
	}
});

test("CA2: a range starting at a protected call folds from the first foldable entry after it", () => {
	const entries = [user(1), call(2, "c1", "compress"), result(3, "c1", "compress", false), user(4), answer(5)];
	const plan = planFold(entries, "m00002", "m00005", "s");
	assert.equal(plan.ok, true);
	if (plan.ok) {
		assert.deepEqual(plan.refs, ["m00004", "m00005"]);
		const first = plan.draft.edits?.find((e) => e.action === "replace");
		assert.equal(first?.target, 4, "summary anchors at the first folded entry, after the carved pair");
	}
});

test("reviewer fix: an idless compress call pairs with its result by tool name (no orphaned kept result)", () => {
	const idless = entry(2, [{ role: "assistant", content: [{ type: "toolCall", name: "compress", arguments: {} }], timestamp: 0 }]);
	const entries = [user(1), idless, result(3, "x", "compress", false), user(4)];
	const p = protectedRefs(entries);
	assert.ok(p.has("m00002") && p.has("m00003"), "idless call and its result both protected");
	const plan = planFold(entries, "m00001", "m00004", "s");
	assert.equal(plan.ok, true);
	if (plan.ok) assert.deepEqual(plan.refs, ["m00001", "m00004"], "pair carved together, never split");
});

test("reviewer fix: an entry sandwiched between a kept call/result pair is kept (summary never splits the pair)", () => {
	const entries = [user(1), call(2, "c1", "compress"), user(3), result(4, "c1", "compress", false), user(5)];
	const plan = planFold(entries, "m00002", "m00005", "s");
	assert.equal(plan.ok, true);
	if (plan.ok) assert.deepEqual(plan.refs, ["m00005"], "only the entry after the result folds");
});

test("P1b: protectedTools never age out; protectedLatestTools use the keep-recent window", () => {
	const asks: EntryRecord[] = [user(1)];
	for (let i = 1; i <= 5; i++) asks.push(call(1 + i * 2, `a${i}`, "ask_user"), result(2 + i * 2, `a${i}`, "ask_user", false));
	assert.equal(protectedRefs(asks, { protectedTools: ["ask_user"] }).size, 10, "all 5 ask_user pairs stay protected");

	const entries = [
		user(1),
		call(2, "b1", "bash"), result(3, "b1", "bash", false),
		user(4),
		call(5, "b2", "bash"), result(6, "b2", "bash", false),
		user(7),
		call(8, "c1", "compress"), result(9, "c1", "compress", false),
	];
	const p = protectedRefs(entries, { protectedLatestTools: ["bash"], compressKeepRecent: 1 });
	assert.deepEqual([...p].sort(), ["m00005", "m00006", "m00008", "m00009"], "only newest bash + newest compress in a 1-window");
	assert.equal(protectedRefs(entries, { compressKeepRecent: 0 }).has("m00008"), false, "keepRecent 0 disables compress latest-protection");

	const manyCompress: EntryRecord[] = [user(1)];
	for (let i = 1; i <= 5; i++) manyCompress.push(call(1 + i * 2, `c${i}`, "compress"), result(2 + i * 2, `c${i}`, "compress", false));
	assert.equal(protectedRefs(manyCompress, { protectedTools: ["compress"] }).size, 10, "listing compress in protectedTools overrides aging");
});

test("P1b: turnAligned keeps user turn anchors verbatim and carves them out of folds", () => {
	const entries = [user(1), answer(2), user(3), answer(4)];
	assert.deepEqual([...protectedRefs(entries, { turnAligned: true })].sort(), ["m00001", "m00003"]);
	const plan = planFold(entries, "m00001", "m00004", "s", undefined, { turnAligned: true });
	assert.equal(plan.ok, true);
	if (plan.ok) assert.deepEqual(plan.refs, ["m00002", "m00004"], "only assistant entries fold around the anchors");
});

test("P0a: a phantom end ref beyond the frontier snaps to the newest ref", () => {
	const entries = [user(1), user(2), user(3)];
	const plan = planFold(entries, "m00001", "m00099", "s");
	assert.equal(plan.ok, true);
	if (plan.ok) {
		assert.equal(plan.snappedEnd, "m00003");
		assert.deepEqual(plan.refs, ["m00001", "m00002", "m00003"]);
	}
	const badStart = planFold(entries, "m00099", "m00100", "s");
	assert.equal(badStart.ok, false, "a phantom START stays an error");
});

test("P1c: lone surrogates in a summary are scrubbed, valid pairs survive", () => {
	const entries = [user(1), user(2)];
	const plan = planFold(entries, "m00001", "m00002", "bad \ud800x lone \udc00 pair \ud83d\ude00 end");
	assert.equal(plan.ok, true);
	if (plan.ok) {
		const summary = (plan.draft.data as any).summary as string;
		assert.ok(summary.includes("�"), "lone surrogates replaced with U+FFFD");
		assert.ok(summary.includes("\ud83d\ude00"), "valid surrogate pair intact");
		assert.equal([...summary].some((ch) => { const c = ch.codePointAt(0)!; return c >= 0xd800 && c <= 0xdfff; }), false);
	}
});

async function setup() {
	const dir = mkdtempSync(join(tmpdir(), "pdw-bc-protected-"));
	const faux = fauxProvider();
	const models = createModels();
	models.setProvider(faux.provider);
	const registry = createRegistry();
	registry.install(billionContextExtension());
	const storage = await openNodeSqliteStorage(join(dir, "s.sqlite"));
	const harness = await Harness.open(storage, { models, registry }, BACKGROUND_CONTEXT);
	harness.resume();
	const model = faux.getModel();
	const conv = await harness.root(BACKGROUND_CONTEXT, { agent: { model: { provider: model.provider, modelId: model.id } } });
	const seen: string[][] = [];
	const record = (answer: ReturnType<typeof fauxAssistantMessage>) => (ctx: { messages: unknown[] }) => {
		seen.push(ctx.messages.map((m) => JSON.stringify(m)));
		return answer;
	};
	const tool = (name: string, args: Record<string, unknown>, id: string) =>
		record(fauxAssistantMessage([fauxToolCall(name, args, { id })], { stopReason: "toolUse" }));
	const say = (text: string) => record(fauxAssistantMessage(text));
	const send = async (content: string) => {
		const s = await conv.submit({ type: "input", content }, BACKGROUND_CONTEXT);
		await s.wait(BACKGROUND_CONTEXT);
	};
	const transcript = async () => {
		const watch = await conv.watch(BACKGROUND_CONTEXT);
		watch.start(() => {});
		await new Promise((r) => setTimeout(r, 100));
		const out = JSON.stringify(watch.value.entries);
		watch.stop?.();
		return out;
	};
	return { faux, conv, seen, tool, say, send, transcript };
}

test("faux: a later compress refolds (supersedes tier-1) a range containing an earlier fold; protected compress pair stays visible", async () => {
	const h = await setup();
	h.faux.setResponses([
		h.say("answer one"),
		h.tool(COMPRESS_TOOL_NAME, { content: "m00001–m00002 first turn\nSUMMARY-ONE" }, "c1"),
		h.say("compressed"),
		h.tool(COMPRESS_TOOL_NAME, { content: "m00001–m00006 everything\nSUMMARY-TWO" }, "c2"),
		h.say("second attempt done"),
		h.say("answer four"),
	]);
	await h.send("FIRST-QUESTION-TEXT");
	await h.send("SECOND-QUESTION-TEXT");
	await h.send("THIRD-QUESTION-TEXT");
	const t = await h.transcript();
	// P1d tier semantics replace the pre-tier clash skip: the second range fully contains the first
	// fold, so it refolds it — SUMMARY-TWO supersedes SUMMARY-ONE in view. The newest-3 compress
	// protection (CA1) still carves the c1 exchange itself out of the fold.
	assert.ok(t.includes("supersedes 1 fold"), "the second compress reports the refold/supersession");
	assert.ok(t.includes("tier 2"), "the refold is recorded as tier 2");
	assert.ok(t.includes("SUMMARY-ONE"), "the transcript keeps the superseded summary entry (never rewritten)");
	await h.send("FOURTH-QUESTION-TEXT");
	const last = h.seen.at(-1)!.join("\n");
	assert.ok(last.includes("SUMMARY-TWO"), "the distilled summary is in view");
	// The c1 toolCall arguments contain the literal text SUMMARY-ONE and stay visible (protected
	// carve), so burying is asserted on the summary-message marker only tier-1's message carried.
	assert.ok(last.includes("Folded m00001–m00006"), "the tier-2 summary message carries the new fold marker");
	assert.ok(!last.includes("Folded m00001–m00002 (2 entries)"), "the superseded tier-1 summary message is buried in view");
	assert.ok(last.includes("c1"), "the original (protected) compress exchange is still in view");
});

test("faux: identical compress resubmit is a no-op success, not a refold (review fix P0a vs P1d)", async () => {
	const h = await setup();
	h.faux.setResponses([
		h.say("answer one"),
		h.tool(COMPRESS_TOOL_NAME, { content: "m00001–m00002 first turn\nSUMMARY-ONE" }, "c1"),
		h.say("compressed"),
		h.tool(COMPRESS_TOOL_NAME, { content: "m00001–m00002 first turn\nSUMMARY-ONE" }, "c2"),
		h.say("resubmitted"),
	]);
	await h.send("FIRST-QUESTION-TEXT");
	await h.send("SECOND-QUESTION-TEXT");
	await h.send("THIRD-QUESTION-TEXT");
	const t = await h.transcript();
	assert.ok(t.includes("identical to fold m00001–m00002 (no-op)"), "identical resubmit reports the no-op");
	assert.ok(t.includes("no-op success"), "identical resubmit is a success receipt, not a retry prompt");
	assert.ok(!t.includes("tier 2"), "identical resubmit does not mint a refold tier");
});

test("faux: a mixed noop+error compress batch still errors (review fix)", async () => {
	const h = await setup();
	h.faux.setResponses([
		h.say("answer one"),
		h.tool(COMPRESS_TOOL_NAME, { content: "m00001–m00002 first turn\nSUMMARY-ONE" }, "c1"),
		h.say("compressed"),
		h.tool(COMPRESS_TOOL_NAME, { content: "m00001–m00002 first turn\nSUMMARY-ONE\n\nm00990–m00991 bogus range\nBAD-SUMMARY" }, "c2"),
		h.say("done"),
	]);
	await h.send("FIRST-QUESTION-TEXT");
	await h.send("SECOND-QUESTION-TEXT");
	await h.send("THIRD-QUESTION-TEXT");
	const t = await h.transcript();
	assert.ok(t.includes("out of range"), "the bogus block is reported");
	assert.ok(t.includes("Nothing folded."), "mixed batch folds nothing");
	assert.ok(!t.includes("Nothing new folded (no-op success)"), "a real error in the batch is not masked as no-op success (receipt phrase, not the description's) ");
});

test("faux: a failed compress exchange can be folded by a later compress", async () => {
	const h = await setup();
	h.faux.setResponses([
		h.say("answer one"),
		h.tool(COMPRESS_TOOL_NAME, { content: "m00090–m00091 nothing\nX" }, "c1"),
		h.say("failed attempt done"),
		h.tool(COMPRESS_TOOL_NAME, { content: "m00001–m00006 first turn plus failed attempt\nSUMMARY-ALL" }, "c2"),
		h.say("folded"),
		h.say("answer four"),
	]);
	await h.send("FIRST-QUESTION-TEXT");
	await h.send("SECOND-QUESTION-TEXT");
	await h.send("THIRD-QUESTION-TEXT");
	const t = await h.transcript();
	assert.ok(t.includes("folded m00001–m00006 (6 entries)"), "the range incl. the failed compress folds");
	await h.send("FOURTH-QUESTION-TEXT");
	const last = h.seen.at(-1)!.join("\n");
	assert.ok(last.includes('"text":"SUMMARY-ALL'), "the new summary replaces the range in the request");
	assert.equal(last.includes("FIRST-QUESTION-TEXT"), false, "folded originals are gone from the request");
});

test("faux: compress/decompress span lines disclose carved entries inside the span", async () => {
	const h = await setup();
	h.faux.setResponses([
		h.say("answer one"),
		h.tool(COMPRESS_TOOL_NAME, { content: "m00001–m00002 first turn\nSUMMARY-ONE" }, "c1"),
		h.say("compressed"),
		h.tool(COMPRESS_TOOL_NAME, { content: "m00003–m00006 around the protected pair\nSUMMARY-AROUND" }, "c2"),
		h.say("second attempt done"),
		h.tool(DECOMPRESS_TOOL_NAME, { ref: "m00003" }, "d1"),
		h.say("restored"),
	]);
	await h.send("FIRST-QUESTION-TEXT");
	await h.send("SECOND-QUESTION-TEXT");
	await h.send("THIRD-QUESTION-TEXT");
	let t = await h.transcript();
	assert.ok(t.includes("folded m00003–m00006 (2 entries; 2 kept entries inside the span)"), `compress result line discloses the carve: ${t.slice(t.indexOf("folded m00003"), t.indexOf("folded m00003") + 140)}`);
	await h.send("FOURTH-QUESTION-TEXT");
	t = await h.transcript();
	assert.ok(t.includes("Restored m00003–m00006 (2 entries; 2 kept entries inside the span)"), `decompress result line discloses the carve: ${t.slice(t.indexOf("Restored m00003"), t.indexOf("Restored m00003") + 140)}`);
});

test("faux: acp_status reports protected-ref and rule counts", async () => {
	const h = await setup();
	h.faux.setResponses([
		h.say("answer one"),
		h.tool(ACP_RULE_TOOL_NAME, { text: "STATUS-RULE-TEXT" }, "r1"),
		h.say("rule added"),
		h.tool(ACP_STATUS_TOOL_NAME, {}, "s1"),
		h.say("status shown"),
	]);
	await h.send("FIRST-QUESTION-TEXT");
	await h.send("add a rule");
	await h.send("status please");
	const t = await h.transcript();
	assert.ok(t.includes("Protected refs: 2"), "acp_rule call+result are the 2 protected refs");
	assert.ok(t.includes("Active rules: 1"), "the added rule is counted");
});
