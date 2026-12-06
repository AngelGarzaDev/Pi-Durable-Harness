// billion-context: the model is told the valid ref range (per request), and an out-of-range compress error names it.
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
import { validRefRange } from "../src/billion-context/refs.ts";
import { planFold } from "../src/billion-context/folds.ts";
import { billionContextExtension } from "../src/billion-context/extension.ts";

function entry(id: number, kind: string, role: string): EntryRecord {
	return { id, conversationId: 1, kind, model: [{ role, content: "x", timestamp: 0 }] } as unknown as EntryRecord;
}

test("validRefRange names the first and last valid ref", () => {
	assert.equal(validRefRange(0), "none (no entries yet)");
	assert.equal(validRefRange(1), "m00001–m00001");
	assert.equal(validRefRange(67), "m00001–m00067");
});

test("an out-of-range compress error names the valid refs", () => {
	const entries = [entry(1, "pi.user", "user"), entry(2, "pi.assistant", "assistant"), entry(3, "pi.user", "user")];
	const plan = planFold(entries, "m00001", "m00200", "x");
	assert.equal(plan.ok, false);
	assert.equal(plan.ok ? "" : plan.error, "ref out of range: m00001..m00200 (valid refs: m00001–m00003)");
});

test("each request tells the model the valid ref range, at the end of the request", async () => {
	const dir = mkdtempSync(join(tmpdir(), "pdw-bc-refnote-"));
	const faux = fauxProvider();
	const models = createModels();
	models.setProvider(faux.provider);
	const registry = createRegistry();
	registry.install(billionContextExtension({ contextLimit: () => 100000 }));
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
	const last = (msgs: unknown[]) => JSON.stringify(msgs.at(-1));
	// Second request: user, assistant, user (3 model entries) plus the new user message. Refs are per entry, so the
	// range must end at the number of entries in the chat when the request is built.
	assert.match(last(seen[1]!), /Valid refs in this chat: m00001–m00003\./);
	assert.match(last(seen[0]!), /Valid refs in this chat: m00001–m00001\./);
});
