// billion-context: a fork keeps the parent's refs for the copied prefix, and folds in one chat do not leak into the other.
// Runs a real Harness with the faux provider (no live calls).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRegistry, Harness, type Conversation, type EntryRecord } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { billionContextExtension } from "../src/extensions/billion-context/extension.ts";
import { assignEntryRefs } from "../src/extensions/billion-context/refs.ts";
import { COMPRESS_TOOL_NAME } from "../src/extensions/billion-context/tools.ts";

async function setup() {
	const dir = mkdtempSync(join(tmpdir(), "pdw-bc-fork-"));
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
	const seen: string[] = [];
	const record = (answer: ReturnType<typeof fauxAssistantMessage>) => (ctx: { messages: unknown[] }) => {
		seen.push(ctx.messages.map((m) => JSON.stringify(m)).join("\n"));
		return answer;
	};
	const say = (text: string) => record(fauxAssistantMessage(text));
	const tool = (name: string, args: Record<string, unknown>, id: string) =>
		record(fauxAssistantMessage([fauxToolCall(name, args, { id })], { stopReason: "toolUse" }));
	return { faux, conv, seen, say, tool };
}

async function send(c: Conversation, content: string) {
	const s = await c.submit({ type: "input", content }, BACKGROUND_CONTEXT);
	await s.wait(BACKGROUND_CONTEXT);
}

async function entriesOf(c: Conversation): Promise<EntryRecord[]> {
	const watch = await c.watch(BACKGROUND_CONTEXT);
	watch.start(() => {});
	await new Promise((r) => setTimeout(r, 150));
	const out = watch.value.entries as EntryRecord[];
	watch.stop?.();
	return out;
}

/** Ref of the transcript entry whose model text contains `needle`. */
function refFor(entries: EntryRecord[], needle: string): string | undefined {
	const map = assignEntryRefs(entries);
	const e = entries.find((x) => JSON.stringify(x.model ?? []).includes(needle));
	return e ? map.refOf.get(e.id) : undefined;
}

test("a fork keeps the parent's refs for the copied prefix when the parent gains entries", async () => {
	const h = await setup();
	h.faux.setResponses([h.say("ANSWER-ONE"), h.say("ANSWER-TWO"), h.say("ANSWER-THREE")]);
	await send(h.conv, "PARENT-Q1");
	await send(h.conv, "PARENT-Q2");
	const beforeFork = await entriesOf(h.conv);
	const anchor = beforeFork.find((e) => JSON.stringify(e.model ?? []).includes("ANSWER-TWO"))!;
	const fork = await h.conv.fork(anchor.id, { ownership: { kind: "ownerless" } }, BACKGROUND_CONTEXT);

	await send(h.conv, "PARENT-Q3");
	const parent = await entriesOf(h.conv);
	const forked = await entriesOf(fork);

	assert.equal(refFor(forked, "PARENT-Q1"), refFor(parent, "PARENT-Q1"), "Q1 keeps its ref in the fork");
	assert.equal(refFor(forked, "ANSWER-TWO"), refFor(parent, "ANSWER-TWO"), "the fork's last ref matches the parent's");
	assert.equal(refFor(forked, "PARENT-Q3"), undefined, "the fork does not get the parent's later entries");
	assert.equal(refFor(parent, "PARENT-Q3"), "m00005", "the parent numbers its new entry after the shared prefix");
});

test("a fold in the fork does not leak into the parent, and the parent's fold does not reach the fork", async () => {
	const h = await setup();
	h.faux.setResponses([
		h.say("ANSWER-ONE"),
		h.say("ANSWER-TWO"),
		h.tool(COMPRESS_TOOL_NAME, { content: "m00001–m00002 first turn\nPARENT-SUMMARY" }, "p1"),
		h.say("PARENT-DONE"),
		h.tool(COMPRESS_TOOL_NAME, { content: "m00001–m00002 first turn\nFORK-SUMMARY" }, "f1"),
		h.say("FORK-DONE"),
		h.say("FORK-NEXT"),
		h.say("PARENT-NEXT"),
	]);
	await send(h.conv, "FIRST-QUESTION-TEXT");
	await send(h.conv, "SECOND-QUESTION-TEXT");
	const beforeFork = await entriesOf(h.conv);
	const anchor = beforeFork.find((e) => JSON.stringify(e.model ?? []).includes("ANSWER-TWO"))!;
	const fork = await h.conv.fork(anchor.id, { ownership: { kind: "ownerless" } }, BACKGROUND_CONTEXT);

	await send(h.conv, "PARENT-ASK");
	await send(fork, "FORK-ASK");
	const parentEntries = await entriesOf(h.conv);
	const forkEntries = await entriesOf(fork);
	const folds = (es: EntryRecord[]) => es.filter((e) => e.kind === "bc.fold").map((e) => (e.data as { summary: string }).summary);
	assert.deepEqual(folds(parentEntries), ["PARENT-SUMMARY"], "the parent has only its own fold");
	assert.deepEqual(folds(forkEntries), ["FORK-SUMMARY"], "the fork has only its own fold");
	assert.equal(h.seen.some((r) => r.includes("PARENT-SUMMARY") && r.includes("FORK-ASK")), false, "the fork's request has no parent fold");
});
