// billion-context BC5: the compress, decompress and acp_status tools, run through a real Harness with the faux provider.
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
import { billionContextExtension } from "../src/extensions/billion-context/extension.ts";
import { ACP_STATUS_TOOL_NAME, acpRuleTool, COMPRESS_TOOL_NAME, DECOMPRESS_TOOL_NAME, acpStatusTool, activeFolds, compressTool, decompressTool, statusOf } from "../src/extensions/billion-context/tools.ts";

test("tool descriptions carry the current semantics (carve/failed/snap, status fields)", () => {
	// PR437 CA2 carve + PR441 P0a snap/P1b config: the compress description must not imply a
	// protected-containing range is refused, and must disclose the failed-compress exception.
	const d = compressTool.description;
	assert.ok(d.includes("carved out and stay visible"), "compress description states the CA2 carve");
	assert.ok(d.includes("failed compress exchange is foldable"), "compress description states the failed-compress exception");
	assert.ok(d.includes("an end ref past the newest ref snaps to it"), "compress description states P0a end-snapping");
	assert.ok(d.includes("A boundary error usually names a candidate ref"), "compress description qualifies which errors name a ref");
	assert.ok(d.includes("content is capped at 200,000 chars"), "compress description states the content cap, not an unbounded block");
	assert.ok(d.includes("no-op success even with a new summary"), "compress description states the partial-overlap no-op semantics");
	assert.ok(decompressTool.description.includes("between the fold's first and last folded refs"), "decompress description covers carved refs inside the span");
	assert.ok(acpRuleTool.description.includes("must be 1–300 chars; at most 50 active rules"), "acp_rule description states its limits");
	assert.equal(d.includes("A rejected block's error names"), false, "compress description no longer overclaims for non-boundary errors");
	assert.equal(d.includes("an out-of-range call returns it"), false, "compress description no longer claims phantom ends error (they snap)");
	const sd = acpStatusTool.description;
	assert.ok(sd.includes("suggested next fold"), "acp_status description lists the P1a suggested-fold field");
	assert.ok(sd.includes("first unfolded ref outside fold spans"), "acp_status description matches its output label");
	assert.ok(sd.includes("protected-ref and rule counts"), "acp_status description lists protected/rule counts");
	assert.ok(sd.includes("actively folded"), "BC-P2a: acp_status description lists the active fold ranges field");
	assert.ok(sd.includes("foldable candidates"), "BC-P2a: acp_status description lists the foldable-runs field");
});

async function setup(contextLimit?: number) {
	const dir = mkdtempSync(join(tmpdir(), "pdw-bc-tools-"));
	const faux = fauxProvider();
	const models = createModels();
	models.setProvider(faux.provider);
	const registry = createRegistry();
	registry.install(billionContextExtension(contextLimit !== undefined ? { contextLimit: () => contextLimit } : {}));
	const storage = await openNodeSqliteStorage(join(dir, "s.sqlite"));
	const harness = await Harness.open(storage, { models, registry }, BACKGROUND_CONTEXT);
	harness.resume();
	const model = faux.getModel();
	const conv = await harness.root(BACKGROUND_CONTEXT, { agent: { model: { provider: model.provider, modelId: model.id } } });
	const seen: string[] = [];
	const record = (answer: ReturnType<typeof fauxAssistantMessage>) => (ctx: { messages: unknown[] }) => {
		seen.push(ctx.messages.map((m) => JSON.stringify(m)).join("\n"));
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

function bcMsg(id: number, role: "user" | "assistant", text: string): EntryRecord {
	return { id, conversationId: 1, kind: "pi.message", model: [{ role, content: [{ type: "text", text }], timestamp: 0 }] } as unknown as EntryRecord;
}
function bcFold(id: number, refs: string[], extra: Record<string, unknown> = {}): EntryRecord {
	return {
		id,
		conversationId: 1,
		kind: "bc.fold",
		data: { startRef: refs[0], endRef: refs.at(-1), summary: "s", refs, ...extra },
	} as unknown as EntryRecord;
}

test("P1d: a later fold containing every ref of an earlier fold supersedes it; partial containment does not", () => {
	const base = [bcMsg(1, "user", "one"), bcMsg(2, "assistant", "two"), bcMsg(3, "user", "three"), bcMsg(4, "assistant", "four")];
	const superseding = [...base, bcFold(5, ["m00001", "m00002"]), bcFold(6, ["m00001", "m00002", "m00003", "m00004"], { tier: 2, supersedes: ["5"] })];
	assert.deepEqual(activeFolds(superseding).map((f) => f.id), ["6"], "contained fold is superseded, not double-counted");
	const s = statusOf(superseding);
	assert.equal(s.folds, 1);
	assert.equal(s.foldedRefs, 4);
	const partial = [...base, bcFold(5, ["m00001", "m00002"]), bcFold(6, ["m00002", "m00003"])];
	assert.deepEqual(activeFolds(partial).map((f) => f.id), ["5", "6"], "partial overlap supersedes nothing (read-side mirror; compress refuses to create it)");
	const undone = [...superseding, { id: 7, conversationId: 1, kind: "bc.unfold", data: { fold: "6", refs: ["m00001"] } } as unknown as EntryRecord];
	assert.deepEqual(activeFolds(undone).map((f) => f.id), [], "decompressing the superseding fold leaves the superseded one buried");
});

test("compress folds a range from the model's own tool call; the next request sees the summary, the transcript keeps the turn", async () => {
	const h = await setup();
	h.faux.setResponses([
		h.say("answer one"),
		h.tool(COMPRESS_TOOL_NAME, { content: "m00001–m00002 first turn\nSUMMARY-OF-FIRST-TURN" }, "c1"),
		h.say("compressed"),
		h.say("answer three"),
	]);
	await h.send("FIRST-QUESTION-TEXT");
	await h.send("SECOND-QUESTION-TEXT");
	const t = await h.transcript();
	assert.ok(t.includes("folded m00001"), "the tool reports the folded range");
	await h.send("THIRD-QUESTION-TEXT");
	const last = h.seen.at(-1)!;
	// The summary also sits in the compress call's arguments, so match the message text form only.
	assert.ok(last.includes('"text":"SUMMARY-OF-FIRST-TURN'), "the model sees the summary as a message (the fold text also carries the restore hint)");
	assert.equal(last.includes("FIRST-QUESTION-TEXT"), false, "the folded question is gone from the request");
	assert.ok((await h.transcript()).includes("FIRST-QUESTION-TEXT"), "the transcript keeps the original");
});

test("acp_status reports the compress-nudge limit, thresholds and current estimate; with no limit it says nudges are disabled", async () => {
	const h = await setup(100000);
	h.faux.setResponses([
		h.say("answer one"),
		h.tool(ACP_STATUS_TOOL_NAME, {}, "s1"),
		h.say("status shown"),
	]);
	await h.send("FIRST-QUESTION-TEXT");
	await h.send("SECOND-QUESTION-TEXT");
	const statusSeen = h.seen.find((s) => s.includes("Compress nudge:"));
	assert.ok(statusSeen, "acp_status output reaches the model");
	assert.ok(statusSeen!.includes("context limit 100000 tokens"), "limit reported");
	assert.ok(statusSeen!.includes("gentle at 80% (80000 tokens)"), "gentle threshold reported in % and tokens");
	assert.ok(statusSeen!.includes("emergency at 90% (90000 tokens)"), "emergency threshold reported in % and tokens");
	assert.ok(statusSeen!.includes("stored-transcript estimate ~"), "current estimate reported (honestly scoped to the stored transcript)");
	assert.ok(statusSeen!.includes("gentle pauses briefly after an adequate fold"), "cadence suppression disclosed (BC-P3 token-growth wording)");
	assert.ok(statusSeen!.includes("of limit"), "estimate shown as a fraction of the limit");

	const h2 = await setup();
	h2.faux.setResponses([
		h2.say("answer one"),
		h2.tool(ACP_STATUS_TOOL_NAME, {}, "s1"),
		h2.say("status shown"),
	]);
	await h2.send("FIRST-QUESTION-TEXT");
	await h2.send("SECOND-QUESTION-TEXT");
	assert.ok(h2.seen.some((s) => s.includes("no context limit configured for this chat — automatic compress nudges are disabled")), "no-limit wording states nudges are disabled");
});

test("decompress restores a folded range, and acp_status reports folds", async () => {
	const h = await setup();
	h.faux.setResponses([
		h.say("answer one"),
		h.tool(COMPRESS_TOOL_NAME, { content: "m00001–m00002 first turn\nSUMMARY-ONLY" }, "c1"),
		h.say("compressed"),
		h.tool(ACP_STATUS_TOOL_NAME, {}, "s1"),
		h.say("status shown"),
		h.tool(DECOMPRESS_TOOL_NAME, { ref: "m00001" }, "d1"),
		h.say("restored"),
		h.say("answer after restore"),
	]);
	await h.send("FIRST-QUESTION-TEXT");
	await h.send("SECOND-QUESTION-TEXT");
	await h.send("THIRD-QUESTION-TEXT");
	assert.ok(h.seen.some((s) => s.includes("Active folds: 1")), "acp_status reports the fold");
	// BC13: status also carries the fold-boundary anchors/rule (2026-12-10 bug: acp_status gave
	// no way to construct a valid range).
	assert.ok(h.seen.some((s) => s.includes("First unfolded ref outside fold spans:")), "acp_status names the first unfolded ref outside fold spans (carved gaps inside a span are visible but not the frontier)");
	assert.ok(h.seen.some((s) => s.includes("must not start at a tool-result ref")), "acp_status documents the boundary rule");
	assert.ok(h.seen.some((s) => s.includes("Active fold ranges: m00001–m00002 (tier 1,")), "BC-P2a: acp_status enumerates the active fold range with its tier");
	assert.ok(h.seen.some((s) => s.includes("Foldable runs:")), "BC-P2a: acp_status lists foldable candidate runs (or none below threshold)");
	await h.send("FOURTH-QUESTION-TEXT");
	const last = h.seen.at(-1)!;
	assert.ok(last.includes("FIRST-QUESTION-TEXT"), "after decompress the original turn is back in the request");
	assert.equal(last.includes('"text":"SUMMARY-ONLY"'), false, "the summary is no longer sent");
});

test("compress refuses a range that is not in the transcript and reports it", async () => {
	const h = await setup();
	h.faux.setResponses([
		h.say("answer one"),
		h.tool(COMPRESS_TOOL_NAME, { content: "m00090–m00091 nothing\nX" }, "c1"),
		h.say("done"),
	]);
	await h.send("FIRST-QUESTION-TEXT");
	await h.send("SECOND-QUESTION-TEXT");
	assert.ok((await h.transcript()).includes("skipped m00090"), "the skipped range is reported");
});

test("BC13: a zero-range compress error surfaces the parser reason instead of only the kind", async () => {
	// Regression for the 2026-12-10 boundary bug: dozens of retries died with the bare
	// "No valid ranges (no-valid-ranges)" while parseCompressArgs had already computed why.
	const h = await setup();
	h.faux.setResponses([
		h.say("answer one"),
		h.tool(COMPRESS_TOOL_NAME, { content: "m00001–m00002" }, "c1"),
		h.say("done"),
	]);
	await h.send("FIRST-QUESTION-TEXT");
	await h.send("SECOND-QUESTION-TEXT");
	const t = await h.transcript();
	assert.ok(t.includes("No valid ranges (no-valid-ranges)"), "the kind is still reported");
	assert.ok(t.includes("dropped entry 0: line entry: missing summary"), "the reason is surfaced on the first failure");
});

test("BC13: dropped entries are reported even when another block folds", async () => {
	const h = await setup();
	h.faux.setResponses([
		h.say("answer one"),
		h.tool(COMPRESS_TOOL_NAME, { content: "m00001–m00002 first turn\nSUMMARY-OK\nm00003–m00004" }, "c1"),
		h.say("done"),
	]);
	await h.send("FIRST-QUESTION-TEXT");
	await h.send("SECOND-QUESTION-TEXT");
	const t = await h.transcript();
	assert.ok(t.includes("folded m00001"), "the good block folds");
	assert.ok(t.includes("dropped entry 1"), "the bad block is named, not silently swallowed");
});
