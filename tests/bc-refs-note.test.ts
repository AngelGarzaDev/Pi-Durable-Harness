// billion-context: the model is NOT sent a ref-range user note on ordinary requests (it answered the
// bookkeeping as if it were the user's latest turn); the valid range is discoverable via acp_status and is
// only included in the per-request note when a fold reminder or a compress nudge is already present.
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
import { validRefRange } from "../src/extensions/billion-context/refs.ts";
import { planFold } from "../src/extensions/billion-context/folds.ts";
import { statusOf } from "../src/extensions/billion-context/tools.ts";
import { billionContextExtension } from "../src/extensions/billion-context/extension.ts";
import { refNoteText } from "../src/extensions/billion-context/nudge.ts";

function entry(id: number, kind: string, role: string): EntryRecord {
	return { id, conversationId: 1, kind, model: [{ role, content: "x", timestamp: 0 }] } as unknown as EntryRecord;
}

test("refNoteText names acp_retrieve alongside compress/decompress (P1e)", () => {
	assert.equal(refNoteText("m00001–m00009"), "Valid refs in this chat: m00001–m00009. Use only these refs with compress, decompress and acp_retrieve (a compress end ref past the newest snaps to it).");
});

test("validRefRange names the first and last valid ref", () => {
	assert.equal(validRefRange(0), "none (no entries yet)");
	assert.equal(validRefRange(1), "m00001–m00001");
	assert.equal(validRefRange(67), "m00001–m00067");
});

test("an out-of-range compress error names the valid refs (phantom start; phantom end snaps, P0a)", () => {
	const entries = [entry(1, "pi.user", "user"), entry(2, "pi.assistant", "assistant"), entry(3, "pi.user", "user")];
	const snapped = planFold(entries, "m00001", "m00200", "x");
	assert.equal(snapped.ok, true, "phantom end ref snaps to the frontier instead of erroring");
	if (snapped.ok) assert.equal(snapped.snappedEnd, "m00003");
	const plan = planFold(entries, "m00200", "m00201", "x");
	assert.equal(plan.ok, false);
	assert.equal(plan.ok ? "" : plan.error, "ref out of range: m00200..m00201 (valid refs: m00001–m00003)");
});

test("acp_status reports the valid ref range on demand", () => {
	const entries = [entry(1, "pi.user", "user"), entry(2, "pi.assistant", "assistant"), entry(3, "pi.user", "user")];
	const s = statusOf(entries);
	assert.equal(s.validRange, "m00001–m00003");
	assert.equal(s.lastRef, "m00003");
	// BC13: foldable-boundary anchors for constructing a compress range without trial and error.
	assert.equal(s.firstUnfoldedRef, "m00001");
	assert.equal(s.newestToolResultRef, undefined);
	const withResult = statusOf([...entries, entry(4, "pi.tool", "toolResult")]);
	assert.equal(withResult.newestToolResultRef, "m00004");
});

async function runFaux(contextLimit: number) {
	const dir = mkdtempSync(join(tmpdir(), "pdw-bc-refnote-"));
	const faux = fauxProvider();
	const models = createModels();
	models.setProvider(faux.provider);
	const registry = createRegistry();
	registry.install(billionContextExtension({ contextLimit: () => contextLimit }));
	const storage = await openNodeSqliteStorage(join(dir, "s.sqlite"));
	const harness = await Harness.open(storage, { models, registry }, BACKGROUND_CONTEXT);
	harness.resume();
	const model = faux.getModel();
	const conv = await harness.root(BACKGROUND_CONTEXT, { agent: { model: { provider: model.provider, modelId: model.id } } });
	const seen: unknown[][] = [];
	faux.setResponses([
		(ctx: { messages: unknown[] }) => {
			seen.push(ctx.messages);
			return fauxAssistantMessage("first");
		},
		(ctx: { messages: unknown[] }) => {
			seen.push(ctx.messages);
			return fauxAssistantMessage("second");
		},
	]);
	const s1 = await conv.submit({ type: "input", content: "hello" }, BACKGROUND_CONTEXT);
	await s1.wait(BACKGROUND_CONTEXT);
	const s2 = await conv.submit({ type: "input", content: "again" }, BACKGROUND_CONTEXT);
	await s2.wait(BACKGROUND_CONTEXT);
	return seen;
}

test("an ordinary request carries no billion-context user note (regression: model parroted the ref note each turn)", async () => {
	const seen = await runFaux(100000);
	for (const msgs of seen) {
		assert.equal(JSON.stringify(msgs).includes("[billion-context]"), false, "no injected user note in an ordinary request");
		assert.equal(JSON.stringify(msgs).includes("Valid refs"), false);
	}
	// The last message is the user's own input, not an appended bookkeeping turn.
	assert.match(JSON.stringify(seen[1]!.at(-1)), /again/);
});

test("when a compress nudge is present, the note also carries the valid ref range", async () => {
	// A tiny context limit forces the emergency nudge, so a note is legitimately sent this request.
	const seen = await runFaux(1);
	assert.match(JSON.stringify(seen[0]!.at(-1)), /\[billion-context\]/);
	assert.match(JSON.stringify(seen[0]!.at(-1)), /Valid refs in this chat: m00001–m00001\./);
	assert.match(JSON.stringify(seen[1]!.at(-1)), /Valid refs in this chat: m00001–m00003\./);
});

test("P1a statusOf suggests the largest foldable run, start-trimmed off a tool result", () => {
	const entries = [entry(1, "test", "toolResult"), entry(2, "test", "user"), entry(3, "test", "user")];
	const s = statusOf(entries);
	assert.equal(s.suggestedFold?.startRef, "m00002");
	assert.equal(s.suggestedFold?.endRef, "m00003");
	assert.equal(s.suggestedFold?.entries, 2);
});

test("P1a statusOf suggestion skips folded refs", () => {
	const fold = { id: 5, conversationId: 1, kind: "bc.fold", data: { startRef: "m00001", endRef: "m00002", summary: "s", refs: ["m00001", "m00002"] } } as unknown as EntryRecord;
	const entries = [entry(1, "test", "user"), entry(2, "test", "user"), entry(3, "test", "user"), entry(4, "test", "user"), fold];
	const s = statusOf(entries);
	assert.equal(s.suggestedFold?.startRef, "m00003");
	assert.equal(s.suggestedFold?.endRef, "m00004");
});
