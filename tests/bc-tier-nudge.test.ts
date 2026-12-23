// BC-P3: tier arbitration + harvest/stall accounting for billion-context status/nudge.
// Unit tests build synthetic transcripts (same bcMsg/bcFold shapes as bc-tools.test.ts);
// the harness test drives a real compress call through the faux provider.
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
import { billionContextHooks } from "../src/extensions/billion-context/nudge.ts";
import { FOLD_KIND } from "../src/extensions/billion-context/folds.ts";
import { COMPRESS_TOOL_NAME, statusOf } from "../src/extensions/billion-context/tools.ts";

const BIG = "x".repeat(4000); // ~1,000 approx tokens
const HUGE = "x".repeat(40000); // ~10,000 approx tokens

function msg(id: number, text: string): EntryRecord {
	return { id, conversationId: 1, kind: "pi.message", model: [{ role: id % 2 ? "user" : "assistant", content: [{ type: "text", text }], timestamp: 0 }] } as unknown as EntryRecord;
}
function fold(id: number, refs: string[], extra: Record<string, unknown> = {}): EntryRecord {
	return { id, conversationId: 1, kind: FOLD_KIND, data: { startRef: refs[0], endRef: refs.at(-1), summary: "s", refs, ...extra } } as unknown as EntryRecord;
}

test("BC-P3 meters: pendingT1 sums effective unfolded mass; summaryMass sums active summaries", () => {
	const entries = [
		msg(1, BIG), msg(2, BIG), fold(11, ["m00001", "m00002"], { summary: "y".repeat(2000) }),
		msg(3, BIG), msg(4, BIG), fold(12, ["m00003", "m00004"], { summary: "y".repeat(2000) }),
		msg(5, BIG), msg(6, BIG), msg(7, BIG), msg(8, BIG),
	];
	const s = statusOf(entries);
	assert.equal(s.folds, 2);
	assert.ok(s.pendingT1 > 3000, `pendingT1=${s.pendingT1} (4 unfolded BIG entries)`);
	assert.ok(s.summaryMass > 800, `summaryMass=${s.summaryMass} (2 x ~500-token summaries)`);
	assert.equal(s.stall, false, "no harvest accounting on pre-BC-P3 folds => no stall");
});

test("BC-P3 arbitration: dominant summary mass suggests consolidation, not a scrap fold", () => {
	const entries = [
		msg(1, BIG), msg(2, BIG), fold(11, ["m00001", "m00002"], { summary: "y".repeat(20000) }),
		msg(3, BIG), msg(4, BIG), fold(12, ["m00003", "m00004"], { summary: "y".repeat(20000) }),
		msg(5, BIG), msg(6, BIG), fold(13, ["m00005", "m00006"], { summary: "y".repeat(20000) }),
		msg(7, "tiny"), msg(8, "tiny"), msg(9, "tiny"), msg(10, "tiny"),
	];
	const s = statusOf(entries);
	assert.equal(s.pendingT1, 0, "sub-threshold unfolded scraps are not effective pending");
	assert.ok(s.summaryMass > 12000, `summaryMass=${s.summaryMass}`);
	assert.equal(s.suggestedFold?.kind, "consolidate");
	assert.equal(s.suggestedFold?.foldCount, 3);
	assert.equal(s.suggestedFold?.startRef, "m00001");
	assert.equal(s.suggestedFold?.endRef, "m00006");
	assert.equal(s.consolidation?.kind, "consolidate");
});

test("BC-P3 stall: a fold harvesting <50% of offered pending routes the suggestion to consolidation even when T1 pending dominates", () => {
	const entries = [
		msg(1, BIG), msg(2, BIG),
		fold(11, ["m00001", "m00002"], { summary: "y".repeat(4000), offeredPending: 450000, sourceTokens: 4000 }),
		msg(3, BIG), msg(4, BIG), fold(12, ["m00003", "m00004"], { summary: "y".repeat(4000) }),
		msg(5, HUGE), msg(6, HUGE),
	];
	const s = statusOf(entries);
	assert.equal(s.stall, true, "4,000 harvested of 450,000 offered is the upstream #5671 treadmill");
	assert.ok(s.pendingT1 > s.summaryMass, `pendingT1=${s.pendingT1} summaryMass=${s.summaryMass}`);
	assert.equal(s.suggestedFold?.kind, "consolidate", "stall removes T1 from the running (upstream #5698)");
});

test("BC-P3 stall clears on a tier-2 distill fold", () => {
	const entries = [
		msg(1, BIG), msg(2, BIG),
		fold(11, ["m00001", "m00002"], { summary: "y".repeat(4000), offeredPending: 450000, sourceTokens: 4000 }),
		msg(3, BIG), msg(4, BIG), fold(12, ["m00003", "m00004"], { summary: "y".repeat(4000) }),
		msg(5, HUGE), msg(6, HUGE),
		fold(13, ["m00001", "m00002", "m00003", "m00004"], { summary: "y".repeat(4000), tier: 2, supersedes: ["11", "12"] }),
	];
	const s = statusOf(entries);
	assert.equal(s.folds, 1, "the distill supersedes both tier-1 folds");
	assert.equal(s.stall, false);
	assert.equal(s.suggestedFold?.kind, "fold", "with the stall cleared and one fold left, T1 pending wins");
});

test("BC-P3 first-sight backlog: a fresh transcript with huge pending suggests immediately", () => {
	const s = statusOf([msg(1, BIG), msg(2, BIG), msg(3, BIG), msg(4, BIG)]);
	assert.ok(s.pendingT1 > 3000, `pendingT1=${s.pendingT1}`);
	assert.equal(s.suggestedFold?.kind, "fold");
	assert.ok((s.suggestedFold?.approxTokens ?? 0) > 3000);
});

test("BC-P2a ranges: foldRanges enumerates active folds; candidateRuns lists effective runs largest-first, excluding folded/protected/sub-threshold", () => {
	const entries = [
		msg(1, BIG), msg(2, BIG), fold(11, ["m00001", "m00002"], { summary: "y".repeat(2000) }),
		msg(3, BIG), msg(4, BIG),
		msg(5, BIG), msg(6, BIG), fold(12, ["m00005", "m00006"], { summary: "y".repeat(4000), tier: 2 }),
		msg(7, HUGE), msg(8, HUGE), msg(9, "tiny"), msg(10, "tiny"),
	];
	const s = statusOf(entries);
	assert.equal(s.foldRanges.length, 2);
	assert.deepEqual(
		s.foldRanges.map((f) => [f.startRef, f.endRef, f.tier]),
		[
			["m00001", "m00002", 1],
			["m00005", "m00006", 2],
		],
		"active folds enumerated in transcript order with tiers (absent tier reads 1)",
	);
	assert.equal(
		s.foldRanges.reduce((sum, f) => sum + f.approxTokens, 0),
		s.summaryMass,
		"foldRanges approx tokens are the summary estimates already summed as summaryMass",
	);
	assert.equal(s.candidateRuns.length, 2, "only the two unfolded effective runs are candidates");
	assert.equal(s.candidateRuns[0]?.startRef, "m00007");
	assert.equal(s.candidateRuns[0]?.endRef, "m00010");
	assert.equal(s.candidateRuns[0]?.entries, 4);
	assert.ok((s.candidateRuns[0]?.approxTokens ?? 0) > 15000, "the HUGE run ranks first");
	assert.equal(s.candidateRuns[1]?.startRef, "m00003");
	assert.equal(s.candidateRuns[1]?.endRef, "m00004", "the run between the folds ends before the folded refs");
	// Sub-threshold and empty transcripts enumerate nothing.
	assert.deepEqual(statusOf([msg(1, "tiny"), msg(2, "tiny")]).candidateRuns, []);
	assert.deepEqual(statusOf([]).foldRanges, []);
	assert.deepEqual(statusOf([]).candidateRuns, []);
	// A protected compress pair (newest exchange) breaks runs and is never inside a candidate.
	const raw = (id: number, model: unknown[]): EntryRecord => ({ id, conversationId: 1, kind: "pi.x", model }) as unknown as EntryRecord;
	const withProtected = [
		msg(1, BIG), msg(2, BIG),
		raw(3, [{ role: "assistant", content: [{ type: "toolCall", id: "c1", name: "compress", arguments: { content: BIG } }], timestamp: 0 }]),
		raw(4, [{ role: "toolResult", toolCallId: "c1", toolName: "compress", isError: false, content: [{ type: "text", text: BIG }], timestamp: 0 }]),
		msg(5, BIG), msg(6, BIG),
	];
	const ps = statusOf(withProtected);
	assert.equal(ps.candidateRuns.length, 2, "the protected pair splits the transcript into two candidate runs");
	assert.ok(
		ps.candidateRuns.every((c) => c.endRef < "m00003" || c.startRef > "m00004"),
		"no candidate range covers the protected refs m00003-m00004",
	);
	// Single-entry effective run is a candidate; equal-size runs tie-break by start ref.
	const single = statusOf([msg(1, HUGE)]);
	assert.equal(single.candidateRuns.length, 1);
	assert.deepEqual(
		[single.candidateRuns[0]?.startRef, single.candidateRuns[0]?.endRef, single.candidateRuns[0]?.entries],
		["m00001", "m00001", 1],
	);
	const tied = statusOf([
		msg(1, BIG), msg(2, BIG), fold(21, ["m00001", "m00002"]),
		msg(3, BIG), msg(4, BIG), fold(22, ["m00005", "m00006"]),
		msg(5, BIG), msg(6, BIG),
		msg(7, BIG), msg(8, BIG),
	]);
	// Runs: m00003-m00004 (only m00005-m00006's entries above are folded by fold22's refs) and m00007-m00008.
	assert.equal(tied.candidateRuns.length, 2);
	assert.equal(tied.candidateRuns[0]?.approxTokens, tied.candidateRuns[1]?.approxTokens, "equal-size runs tie");
	assert.deepEqual(tied.candidateRuns.map((c) => c.startRef), ["m00003", "m00007"], "ties order by start ref asc");
	// Boundary trim applies to candidates: a run never starts at a tool-result ref.
	const trimmed = statusOf([
		raw(1, [{ role: "toolResult", toolCallId: "x1", toolName: "bash", isError: false, content: [{ type: "text", text: BIG }], timestamp: 0 }]),
		raw(2, [{ role: "user", content: [{ type: "text", text: BIG }], timestamp: 0 }]),
		raw(3, [{ role: "assistant", content: [{ type: "text", text: BIG }], timestamp: 0 }]),
	]);
	assert.equal(trimmed.candidateRuns.length, 1);
	assert.equal(trimmed.candidateRuns[0]?.startRef, "m00002", "leading tool-result is trimmed from the candidate");
	assert.equal(trimmed.candidateRuns[0]?.entries, 2);
});

async function setup() {
	const dir = mkdtempSync(join(tmpdir(), "pdw-bc-tier-"));
	const faux = fauxProvider();
	const models = createModels();
	models.setProvider(faux.provider);
	const registry = createRegistry();
	registry.install(billionContextExtension({ contextLimit: () => 250000 }));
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

test("BC-P3 compress: result reports harvest vs offered and the fold banks offeredPending/sourceTokens", async () => {
	const h = await setup();
	h.faux.setResponses([
		h.say("answer one"),
		h.tool(COMPRESS_TOOL_NAME, { content: `m00001–m00002 first turn\n${"SUMMARY".repeat(20)}` }, "c1"),
		h.say("compressed"),
	]);
	await h.send("x".repeat(8000));
	await h.send("y".repeat(8000));
	const t = await h.transcript();
	assert.ok(t.includes("harvested ~"), "compress result carries the harvest line");
	assert.ok(t.includes("offered; est. net saved ~"), "compress result carries the net-saving estimate");
	const foldEntries = JSON.parse(t).filter((e: any) => e.kind === "bc.fold");
	assert.equal(foldEntries.length, 1);
	const data = foldEntries[0].data;
	assert.ok(data.offeredPending > 3000 && data.offeredPending < 5500, `offeredPending=${data.offeredPending} (two ~8,000-char turns offered)`);
	assert.ok(data.sourceTokens > 1500 && data.sourceTokens < 2600, `sourceTokens=${data.sourceTokens} (first turn harvested)`);
});

test("BC-P3 multi-block compress: offered pending is split by harvested share, not banked in full per fold", async () => {
	const h = await setup();
	h.faux.setResponses([
		h.say("answer one"),
		h.tool(COMPRESS_TOOL_NAME, { content: "m00001–m00001 first\nSUMMARY-A\nm00002–m00003 second\nSUMMARY-B" }, "c1"),
		h.say("compressed"),
	]);
	await h.send("x".repeat(8000));
	await h.send("y".repeat(8000));
	const t = await h.transcript();
	assert.equal((t.match(/harvested ~/g) ?? []).length, 2, "both folds report harvest");
	const foldEntries = JSON.parse(t).filter((e: any) => e.kind === "bc.fold");
	assert.equal(foldEntries.length, 2);
	const offered = foldEntries.map((e: any) => e.data.offeredPending as number);
	// Pool is ~4,000 tokens; a correct batch splits it (~2,000 each) instead of banking ~4,000 on both.
	assert.ok(offered.every((v) => v > 1000 && v < 3200), `offered shares=${offered.join(",")}`);
	assert.ok(offered[0]! + offered[1]! <= 4400, `shares sum to the pool, not double it: ${offered.join("+")}`);
});

test("BC-P3 pre-valve band: emergency text fires from the pre-truncation estimate even when the valve relieves the sent view", async () => {
	const mk = (chars: number, i: number) => ({ role: i % 2 ? "assistant" : "user", content: [{ type: "text", text: "z".repeat(chars) }], timestamp: 0 }) as any;
	const messages = [...Array.from({ length: 12 }, (_, i) => mk(8000, i)), ...Array.from({ length: 8 }, (_, i) => mk(3900, i + 12))];
	const entries = messages.map((m, i) => ({ id: `e${i + 1}`, conversationId: 1, kind: "x", model: [JSON.parse(JSON.stringify(m))] }) as any);
	const [reg] = billionContextHooks(() => 10000) as any[];
	const api: any = { conversationId: 5, entries: async () => ({ items: entries, next: undefined }) };
	const out: any = await reg.handlers.beforeRequest({ messages }, api, {});
	assert.ok(out, "hook returns a replacement view");
	const sent = out.messages.map((m: any) => JSON.stringify(m)).join("\n");
	assert.ok(sent.includes("Emergency truncation"), "the valve elided older giants so the request fits");
	const note = out.messages.at(-1).content.map((b: any) => b.text ?? "").join("\n");
	assert.ok(note.includes("nearly full"), `emergency voice fires from pre-valve pressure, got: ${note.slice(0, 160)}`);
});

test("BC-P3 single huge entry: pendingT1 counts it and it outranks legacy scrap runs", () => {
	const entries = [
		msg(1, "tiny"), msg(2, "tiny"), fold(11, ["m00001", "m00002"], { summary: "y".repeat(2000) }),
		msg(3, HUGE),
		msg(4, "tiny"), msg(5, "tiny"), fold(12, ["m00004", "m00005"], { summary: "y".repeat(2000) }),
	];
	const s = statusOf(entries);
	assert.ok(s.pendingT1 > 9000, `pendingT1=${s.pendingT1} (single HUGE entry)`);
	assert.equal(s.suggestedFold?.kind, "fold");
	assert.equal(s.suggestedFold?.startRef, "m00003");
	assert.equal(s.suggestedFold?.entries, 1);
});

test("BC-P3 stall clears on an adequate manual fold banking offeredPending=0", () => {
	const entries = [
		msg(1, BIG), msg(2, BIG),
		fold(11, ["m00001", "m00002"], { summary: "y".repeat(4000), offeredPending: 450000, sourceTokens: 4000 }),
		msg(3, BIG), msg(4, BIG),
		fold(12, ["m00003", "m00004"], { summary: "y".repeat(4000), offeredPending: 0, sourceTokens: 100 }),
	];
	assert.equal(statusOf(entries).stall, false);
});
