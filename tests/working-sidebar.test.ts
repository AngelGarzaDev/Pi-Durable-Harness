// SWI2: the server-side working tracker marks a busy NON-OPEN chat and clears it when the run ends.
// Real Harness over SQLite tmpdir with the faux provider, parked on ask_user (the steer.test.ts pattern);
// the tracker is the unit src/server.ts wires to watchDoc(LiveDoc)+snapshot with a flip broadcast.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRegistry, Harness, LiveDoc, type TaskId } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { ASK_TOOL, AnswerSignal, askExtension, pendingQuestions } from "../src/agent/ask.ts";
import { WorkingTracker } from "../src/agent/working-watch.ts";

async function waitFor<T>(read: () => T | undefined, ms = 15000): Promise<T> {
	const end = Date.now() + ms;
	for (;;) {
		const v = read();
		if (v !== undefined) return v;
		if (Date.now() > end) throw new Error("timed out waiting");
		await new Promise((r) => setTimeout(r, 50));
	}
}

test("tracker marks a busy non-open chat, flips on/off, and clears when the run ends", async () => {
	const dir = mkdtempSync(join(tmpdir(), "pdw-working-sidebar-"));
	const faux = fauxProvider();
	const models = createModels();
	models.setProvider(faux.provider);
	const registry = createRegistry();
	registry.install(askExtension());
	const storage = await openNodeSqliteStorage(join(dir, "session.sqlite"));
	const harness = await Harness.open(storage, { models, registry }, BACKGROUND_CONTEXT);
	harness.resume();
	const flips: Record<string, string>[] = [];
	const attentions: unknown[] = [];
	const tracker = new WorkingTracker(
		{
			watchDoc: (id) => harness.watchDoc(LiveDoc, id, BACKGROUND_CONTEXT),
			snapshotLive: (id) => harness.snapshot(LiveDoc, id, BACKGROUND_CONTEXT),
		},
		(working, attention) => { flips.push({ ...working }); attentions.push(JSON.parse(JSON.stringify(attention))); },
	);
	try {
		const model = faux.getModel();
		const root = await harness.root(BACKGROUND_CONTEXT, { agent: { model: { provider: model.provider, modelId: model.id } } });
		// A second, ownerless chat (the "non-open" chat). It needs its own model configured, or its first
		// run dies no_model and pi.live.run vanishes before anything can observe it (SWI1 probe gotcha).
		const other = await harness.createConversation({ ownership: { kind: "ownerless" } }, BACKGROUND_CONTEXT);
		await other.configure({ model: { provider: model.provider, modelId: model.id } }, BACKGROUND_CONTEXT);

		await tracker.refresh([root.id, other.id]);
		assert.equal(tracker.label(root.id), null, "both chats idle at attach time");
		assert.equal(tracker.label(other.id), null);
		assert.deepEqual(tracker.workingMap(), {});

		faux.setResponses([
			fauxAssistantMessage([fauxToolCall(ASK_TOOL, { question: "Which colour?", options: ["Red", "Blue"] }, { id: "c1" })], { stopReason: "toolUse" }),
			fauxAssistantMessage("Done: Blue."),
		]);
		const watch = await other.watch(BACKGROUND_CONTEXT);
		watch.start(() => {});
		try {
			await other.submit({ type: "input", content: "pick a colour", whenBusy: "followUp" }, BACKGROUND_CONTEXT);
			// The first flip is the plain "Working…" (run started, tool slot not published yet); wait for the
			// parked-tool label, which arrives as a label-only update and does not re-broadcast.
			const label = await waitFor(() => {
				const l = tracker.label(other.id);
				return l?.includes("ask_user") ? l : undefined;
			});
			assert.match(label, /ask_user/, "parked run is marked working with the waiting tool in the label");
			const attention = await waitFor(() => { const a = tracker.attention(other.id); return a?.questions[0] ? a : undefined; });
			assert.equal(attention.questions[0]?.question, "Which colour?", "parked question is in the attention map (QN1)");
			assert.ok(attentions.some((a) => JSON.stringify(a).includes("Which colour?")), "an attention flip was broadcast while parked");
			assert.equal(tracker.label(root.id), null, "the idle other chat stays unmarked");
			assert.ok(flips.some((f) => typeof f[String(other.id)] === "string"), "an idle->working flip was broadcast (with the label at flip time)");
			assert.ok(flips.every((f) => !f[String(root.id)]), "no flip ever marks the idle chat");

			const question = await waitFor(() => pendingQuestions(watch.value.docs)[0]);
			const result = await harness.signal(question.taskId as unknown as TaskId, AnswerSignal, question.key, { text: "Blue" }, BACKGROUND_CONTEXT);
			assert.equal(result, "delivered");

			await waitFor(() => (tracker.label(other.id) === null ? true : undefined));
			assert.deepEqual(tracker.workingMap(), {}, "the mark clears when the run ends");
			assert.equal(tracker.attention(other.id), undefined, "attention clears when the run ends (QN1)");
			assert.deepEqual(tracker.attentionMap(), {});
			const last = flips[flips.length - 1];
			assert.ok(last && !(String(other.id) in last), "a working->idle flip was broadcast without the chat");

			// Refreshing to an empty set stops the watches (a deleted/hidden chat must not keep a stale mark).
			await tracker.refresh([]);
			assert.equal(tracker.label(other.id), null);
		} finally {
			await watch.stop();
		}
	} finally {
		await tracker.stopAll();
		await harness.close(BACKGROUND_CONTEXT);
	}
});
