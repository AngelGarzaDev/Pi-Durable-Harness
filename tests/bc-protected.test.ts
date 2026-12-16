// billion-context Card 3: compress/acp_rule exchanges are always protected from folding,
// except a failed (isError) compress exchange, which folded nothing and stays foldable.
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
import { planFold, protectedRefs } from "../src/extensions/billion-context/folds.ts";
import { ACP_RULE_TOOL_NAME, ACP_STATUS_TOOL_NAME, COMPRESS_TOOL_NAME } from "../src/extensions/billion-context/tools.ts";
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

test("a successful compress exchange is refused, naming the protected ref and tool", () => {
	const entries = [user(1), call(2, "c1", "compress"), result(3, "c1", "compress", false), user(4)];
	assert.deepEqual([...protectedRefs(entries)].sort(), ["m00002", "m00003"]);
	const plan = planFold(entries, "m00001", "m00003", "s");
	assert.equal(plan.ok, false);
	if (!plan.ok) {
		assert.match(plan.error, /includes protected m00002 \(compress exchange\)/);
		assert.match(plan.error, /range m00001–m00003/);
		assert.match(plan.error, /compress and acp_rule exchanges cannot be folded/);
	}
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
		const plan = planFold(entries, "m00001", "m00003", "s");
		assert.equal(plan.ok, false);
		if (!plan.ok) assert.match(plan.error, /protected m00002 \(acp_rule exchange\)/);
	}
});

test("an unpaired compress/acp_rule call is protected", () => {
	const entries = [user(1), call(2, "c1", "compress")];
	assert.deepEqual([...protectedRefs(entries)], ["m00002"]);
	assert.equal(planFold(entries, "m00001", "m00002", "s").ok, false);
});

test("boundary ranges that exclude the protected exchange are unaffected", () => {
	const entries = [user(1), answer(2), call(3, "c1", "compress"), result(4, "c1", "compress", false), user(5), answer(6)];
	assert.equal(planFold(entries, "m00001", "m00002", "before").ok, true, "range ending before the call");
	assert.equal(planFold(entries, "m00005", "m00006", "after").ok, true, "range starting after the result");
	assert.equal(planFold(entries, "m00001", "m00004", "incl").ok, false, "range including the exchange");
});

test("a parallel burst holding a protected call is refused whole", () => {
	const entries = [user(1), burst(2, [["b1", "bash"], ["c1", "compress"]]), result(3, "b1", "bash", false), result(4, "c1", "compress", false), user(5)];
	const p = protectedRefs(entries);
	assert.ok(p.has("m00002") && p.has("m00004"), "call entry and compress result protected");
	assert.equal(p.has("m00003"), false, "the bash result alone is not protected");
	const plan = planFold(entries, "m00001", "m00004", "s");
	assert.equal(plan.ok, false);
	if (!plan.ok) assert.match(plan.error, /protected m00002 \(compress exchange\)/);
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
	assert.equal(plan.ok, false);
	if (!plan.ok) assert.match(plan.error, /protected m00004 \(compress exchange\)/);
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

test("faux: a successful compress cannot be folded by a later compress; originals stay visible", async () => {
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
	assert.ok(t.includes("skipped m00001"), "the second compress reports the skipped range");
	assert.ok(t.includes("includes protected m00004 (compress exchange)"), "the skip names the protected compress ref");
	await h.send("FOURTH-QUESTION-TEXT");
	const last = h.seen.at(-1)!.join("\n");
	assert.ok(last.includes("SUMMARY-ONE"), "the first fold summary is still in view (not folded away by the second compress)");
	assert.ok(last.includes("m00001–m00002"), "the original compress call is still in view");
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
