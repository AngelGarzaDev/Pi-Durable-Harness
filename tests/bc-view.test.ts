// billion-context BC4: refs, fold planning, and folds applied by Durable to the model context (faux provider, no network).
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
import { assignEntryRefs, indexToRef, refToIndex } from "../src/extensions/billion-context/refs.ts";
import { FOLD_KIND, foldsOf, planFold } from "../src/extensions/billion-context/folds.ts";
import { billionContextExtension } from "../src/extensions/billion-context/extension.ts";

function entry(id: number, kind: string, role?: string, withModel = true): EntryRecord {
	const model = withModel && role ? [{ role, content: "x", timestamp: 0 }] : undefined;
	return { id, conversationId: 1, kind, model } as unknown as EntryRecord;
}

test("refs are five digits, widen past 99999, and round-trip", () => {
	assert.equal(indexToRef(1), "m00001");
	assert.equal(indexToRef(12), "m00012");
	assert.equal(indexToRef(100000), "m100000");
	assert.equal(refToIndex("m00012"), 12);
	assert.equal(refToIndex("M12"), 12);
	assert.equal(refToIndex("BLOCKED"), null);
	assert.equal(refToIndex("m0"), null);
	assert.throws(() => indexToRef(0), RangeError);
});

test("refs number only the entries that carry model messages, in transcript order", () => {
	const entries = [entry(10, "pi.user", "user"), entry(11, "pi.note", undefined, false), entry(12, "pi.assistant", "assistant")];
	const map = assignEntryRefs(entries);
	assert.equal(map.refOf.get(10), "m00001");
	assert.equal(map.refOf.get(11), undefined);
	assert.equal(map.refOf.get(12), "m00002");
	assert.equal(map.entryOf.get("m00002")?.id, 12);
});

test("planFold replaces the first covered entry and omits the rest, and refuses to split a tool call", () => {
	const entries = [
		entry(1, "pi.user", "user"),
		entry(2, "pi.assistant", "assistant"),
		entry(3, "pi.tool", "toolResult"),
		entry(4, "pi.assistant", "assistant"),
	];
	const ok = planFold(entries, "m00001", "m00003", "summary of 1-3");
	assert.equal(ok.ok, true);
	if (!ok.ok) return;
	assert.equal(ok.draft.kind, FOLD_KIND);
	assert.deepEqual(ok.refs, ["m00001", "m00002", "m00003"]);
	assert.deepEqual(ok.draft.edits?.map((e) => [e.target, e.action]), [[1, "replace"], [2, "omit"], [3, "omit"]]);
	assert.equal(planFold(entries, "m00003", "m00004", "x").ok, false, "range starting at a tool result is refused");
	assert.equal(planFold(entries, "m00002", "m00002", "x").ok, false, "an assistant that calls a tool is refused when its result is outside the range");
	// BC13 (2026-12-10 boundary bug): the refusal must name the nearest valid boundary so the
	// first failed attempt is the last — no trial-and-error ref guessing.
	const endErr = planFold(entries, "m00001", "m00002", "x");
	assert.equal(endErr.ok, false);
	if (!endErr.ok) assert.match(endErr.error, /end at m00003 instead/, "end-at-call error names the result ref to end at");
	const startErr = planFold(entries, "m00003", "m00004", "x");
	assert.equal(startErr.ok, false);
	if (!startErr.ok) assert.match(startErr.error, /start at m00002 instead/, "start-at-result error names the call ref to start at");
	assert.equal(planFold(entries, "m00004", "m00004", "x").ok, true, "a final assistant answer with no result after it is fine");
	assert.equal(planFold(entries, "m00002", "m00002", "  ").ok, false, "an empty summary is refused");
	const snappedEnd = planFold(entries, "m00001", "m00009", "x");
	assert.equal(snappedEnd.ok, true, "phantom end snaps to the newest ref (P0a)");
	if (snappedEnd.ok) assert.equal(snappedEnd.snappedEnd, snappedEnd.refs.at(-1), "snappedEnd names the clamped end ref");
	assert.equal(planFold(entries, "m00009", "m00010", "x").ok, false, "phantom start is refused");
	assert.equal(planFold(entries, "m00009", "m00001", "x").ok, false, "reversed phantom start is refused (review fix)");
	assert.equal(planFold(entries, "nope", "m00002", "x").ok, false, "bad ref is refused");
	const reversed = planFold(entries, "m00004", "m00002", "rev");
	assert.equal(reversed.ok && reversed.refs[0], "m00002", "reversed pair selects the same range");
});

test("a fold entry lists its covered refs for the transcript", () => {
	const e = { ...entry(9, FOLD_KIND), data: { startRef: "m00001", endRef: "m00002", summary: "s", refs: ["m00001", "m00002"] } } as unknown as EntryRecord;
	assert.deepEqual(foldsOf([e, entry(10, "pi.user", "user")]).map((f) => f.summary), ["s"]);
});

test("Durable applies a fold to the next request: the folded turn is replaced, the transcript keeps it", async () => {
	const dir = mkdtempSync(join(tmpdir(), "pdw-bc-view-"));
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
	const reply = (text: string) => (ctx: { messages: unknown[] }) => {
		seen.push(ctx.messages.map((m) => JSON.stringify(m)));
		return fauxAssistantMessage(text);
	};
	faux.setResponses([reply("answer one"), reply("answer two"), reply("answer three")]);
	const wait = async (text: string) => {
		const watch = await conv.watch(BACKGROUND_CONTEXT);
		watch.start(() => {});
		for (let i = 0; i < 300; i++) {
			if (JSON.stringify(watch.value.entries).includes(text)) return watch;
			await new Promise((r) => setTimeout(r, 50));
		}
		throw new Error(`timed out waiting for ${text}`);
	};
	const s1 = await conv.submit({ type: "input", content: "FIRST-QUESTION-TEXT" }, BACKGROUND_CONTEXT);
	await s1.wait(BACKGROUND_CONTEXT);
	await wait("answer one");
	const watch = await conv.watch(BACKGROUND_CONTEXT);
	watch.start(() => {});
	const all = watch.value.entries as unknown as EntryRecord[];
	const ordered = [...all].sort((a, b) => a.id - b.id);
	const refs = assignEntryRefs(ordered);
	assert.equal(refs.ordered.length, 2, "one user turn and one answer carry model messages");
	const plan = planFold(ordered, "m00001", "m00002", "SUMMARY-OF-FIRST-TURN");
	assert.equal(plan.ok, true);
	if (!plan.ok) return;
	await conv.submit({ type: "write", entry: plan.draft }, BACKGROUND_CONTEXT);
	const s2 = await conv.submit({ type: "input", content: "SECOND-QUESTION-TEXT" }, BACKGROUND_CONTEXT);
	await s2.wait(BACKGROUND_CONTEXT);
	const last = seen.at(-1)!.join("\n");
	assert.ok(last.includes("SUMMARY-OF-FIRST-TURN"), "the model sees the fold summary");
	assert.equal(last.includes("FIRST-QUESTION-TEXT"), false, "the folded user text is gone from the request");
	assert.ok(last.includes("SECOND-QUESTION-TEXT"), "the new input is still sent");
	await new Promise((r) => setTimeout(r, 100));
	const final = JSON.stringify(watch.value.entries);
	assert.ok(final.includes("FIRST-QUESTION-TEXT"), "the transcript still holds the original turn");
	assert.ok(final.includes(FOLD_KIND), "the fold is an entry in the transcript");
});

// Regression (decompress never used): the model must see the folded range and a restore hint in the fold itself.
test("the fold summary names its range and the decompress ref", () => {
	const plan = planFold([entry(1, "pi.user", "user"), entry(2, "pi.assistant", "assistant"), entry(3, "pi.user", "user")], "m00001", "m00002", "SUMMARY");
	assert.ok(plan.ok);
	const shown = (plan.draft.edits![0] as { messages: { content: { text: string }[] }[] }).messages[0]!.content[0]!.text;
	assert.ok(shown.startsWith("SUMMARY"), "summary first");
	assert.ok(shown.includes("Folded m00001–m00002 (2 entries)"), "range shown");
	assert.ok(shown.includes('decompress(ref: "m00001")'), "restore hint shown");
	assert.ok(shown.includes("do not guess from the summary"), "the hint says when to use it");
	const suffix = shown.slice("SUMMARY".length);
	assert.ok(suffix.length < 125, `CA3 lean suffix: ${suffix.length} chars (was ~157/fold)`);
});

test("CA3: the per-request fold list caps at the newest 8 ranges plus an older count", async () => {
	// PR6 path flip: billion-context moved src/ -> src/extensions/ (import added by PR #437 on the old path, merged in).
	const { formatFoldList } = await import("../src/extensions/billion-context/nudge.ts");
	const mk = (n: number) => Array.from({ length: n }, (_, i) => ({ first: `m${String(i + 1).padStart(5, "0")}`, last: "m00009" }));
	assert.equal(formatFoldList(mk(3)), "m00001–m00009, m00002–m00009, m00003–m00009");
	const capped = formatFoldList(mk(11));
	assert.ok(capped.startsWith("…+3 older · m00004–m00009"), `newest 8 shown, older counted: ${capped}`);
	assert.equal(capped.includes("m00001–m00009"), false, "oldest ranges not listed");
});

test("the per-request note lists active folds found in the request", async () => {
	const { activeFolds } = await import("../src/extensions/billion-context/nudge.ts");
	const msgs = [
		{ role: "user", content: [{ type: "text", text: "S\n\n[billion-context] Folded m00001–m00004 (4 entries). To see the exact original wording, call decompress(ref: \"m00001\") first." }], timestamp: 0 },
		{ role: "user", content: [{ type: "text", text: "S2\n\n[billion-context] Folded m00005–m00009 (5 entries) — decompress(ref: \"m00005\") restores; do not guess from the summary." }], timestamp: 0 },
		{ role: "user", content: [{ type: "text", text: "plain" }], timestamp: 0 },
	] as any;
	assert.deepEqual(activeFolds(msgs), [
		{ first: "m00001", last: "m00004" },
		{ first: "m00005", last: "m00009" },
	]);
});
