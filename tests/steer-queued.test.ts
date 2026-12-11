// SQ2: queuedMessages() extracts steer/follow-up inputs waiting in pi.inbox, and a queued message leaves
// the inbox in the same step its transcript entry appears (one commit), so the browser card never duplicates.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRegistry, Harness, type SubmissionId, type TaskId } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { ASK_TOOL, AnswerSignal, askExtension, pendingQuestions } from "../src/ask.ts";
import { hasStrandedQueuedMessage, queuedMessages } from "../src/steer.ts";

const docs = (inbox: unknown) => ({ "pi.inbox": inbox }) as Record<string, unknown>;

test("queuedMessages reads steer and followUp items in order, with numeric ids", () => {
	assert.deepEqual(
		queuedMessages(docs({
			items: [
				{ id: 13, mode: "steer", content: "STEER-TEXT use pnpm" },
				{ id: 14, mode: "followUp", content: [{ type: "text", text: "then " }, { type: "text", text: "stairs" }] },
			],
		})),
		[
			{ text: "STEER-TEXT use pnpm", kind: "steer", id: 13 },
			{ text: "then stairs", kind: "followUp", id: 14 },
		],
	);
});

// A background delegate's reporter post (delegateReportText in src/delegate/tool.ts) is tagged
// delegateReport and its submission id is withheld, so the browser card says "subagent response"
// and offers no Delete — deleting would withdraw the answer before the parent agent receives it.
// Ordinary user messages keep their id and no tag, even ones mentioning subagents mid-text.
test("queuedMessages tags background-delegate reports and withholds their id", () => {
	assert.deepEqual(
		queuedMessages(docs({
			items: [
				{ id: 21, mode: "followUp", content: "[Background subagent researcher finished] Run run-t1, child chat 7.\n\nTHE ANSWER" },
				{ id: 22, mode: "followUp", content: "[Background subagent oracle timeout] Run run-t2. Timed out." },
				{ id: 23, mode: "followUp", content: "my own follow-up about a [Background subagent researcher finished] story" },
			],
		})),
		[
			{ text: "[Background subagent researcher finished] Run run-t1, child chat 7.\n\nTHE ANSWER", kind: "followUp", delegateReport: true },
			{ text: "[Background subagent oracle timeout] Run run-t2. Timed out.", kind: "followUp", delegateReport: true },
			{ text: "my own follow-up about a [Background subagent researcher finished] story", kind: "followUp", id: 23 },
		],
	);
});

// A queued input strands when its run failed (or turn-limited) while it sat in pi.inbox: no live
// run means no boundary will ever place it. The server drains exactly that state with a continue.
// This covers ordinary user steer/follow-ups, not only delegate reports: under pi-durable's
// default afterFailedRun "keep" a failed run leaves user items queued the same way, and the
// previous delegate-only predicate left them stranded forever (owner report 2026-12-11).
test("hasStrandedQueuedMessage is true only for a queued input with no live run", () => {
	const report = { id: 41, mode: "steer", content: "[Background subagent researcher finished] Run run-t1.\n\nANSWER" };
	const reportFollowUp = { id: 42, mode: "followUp", content: "[Background subagent oracle timeout] Run run-t2. Timed out." };
	const mine = { id: 43, mode: "followUp", content: "my own queued follow-up" };
	const mineSteer = { id: 44, mode: "steer", content: "my own queued steer" };
	const withLive = (live: unknown, items: unknown[]) => ({ "pi.live": live, "pi.inbox": { items } }) as Record<string, unknown>;
	// No live run (run absent from pi.live) + anything deliverable waiting: stranded — user or
	// delegate item, steer or follow-up alike. (The mine-alone cases flip from the old
	// delegate-only predicate's false; that pin is exactly the reported bug.)
	assert.equal(hasStrandedQueuedMessage(withLive({}, [report])), true);
	assert.equal(hasStrandedQueuedMessage(withLive({}, [mine])), true);
	assert.equal(hasStrandedQueuedMessage(withLive({}, [mineSteer])), true);
	assert.equal(hasStrandedQueuedMessage(withLive({}, [mine, reportFollowUp])), true);
	// A live run (even one only in its after-run tasks) will place it at the next boundary.
	assert.equal(hasStrandedQueuedMessage(withLive({ run: {} }, [mine])), false);
	assert.equal(hasStrandedQueuedMessage(withLive({ run: { afterRun: {} } }, [report])), false);
	// Nothing queued, no live doc at all, and odd shapes: never stranded, never throws.
	assert.equal(hasStrandedQueuedMessage(withLive({}, [])), false);
	assert.equal(hasStrandedQueuedMessage(docs({ items: [report] })), false);
	assert.equal(hasStrandedQueuedMessage(undefined), false);
	assert.equal(hasStrandedQueuedMessage(docs("junk")), false);
});

test("queuedMessages skips write items, odd shapes, and empty text without throwing", () => {
	assert.deepEqual(queuedMessages(undefined), []);
	assert.deepEqual(queuedMessages({}), []);
	assert.deepEqual(queuedMessages(docs("junk")), []);
	assert.deepEqual(queuedMessages(docs(42)), []);
	assert.deepEqual(queuedMessages(docs(null)), []);
	assert.deepEqual(queuedMessages(docs({ items: "nope" })), []);
	assert.deepEqual(queuedMessages(docs({ items: [] })), []);
	assert.deepEqual(
		queuedMessages(docs({
			items: [
				null,
				"name",
				7,
				{ id: 1, mode: "write", entry: { text: "display only" } },
				{ id: 2, mode: "STEER", content: "wrong case" },
				{ id: 3, mode: "steer" },
				{ id: 4, mode: "steer", content: 42 },
				{ id: 5, mode: "steer", content: { text: "object content" } },
				{ id: 6, mode: "followUp", content: [] },
				{ id: 7, mode: "followUp", content: [{ type: "image", source: "x" }] },
				{ id: 8, mode: "followUp", content: "" },
				{ id: 9, mode: "steer", content: [{ type: "text", text: 42 }, { type: "text", text: "kept" }] },
				{ mode: "steer", content: "no id, kept" },
				{ id: "11", mode: "followUp", content: "string id dropped, item kept" },
				{ id: 12, mode: "followUp", content: "entry-carrying", entry: { role: "user" } },
			],
		})),
		[
			{ text: "kept", kind: "steer", id: 9 },
			{ text: "no id, kept", kind: "steer" },
			{ text: "string id dropped, item kept", kind: "followUp" },
			{ text: "entry-carrying", kind: "followUp", id: 12 },
		],
	);
	// Duplicate texts with distinct ids are distinct queued messages.
	assert.equal(queuedMessages(docs({ items: [{ id: 1, mode: "steer", content: "same" }, { id: 2, mode: "steer", content: "same" }] })).length, 2);
});

// Deleting a queued message: the server's queued-delete handler withdraws the submission by its pi.inbox
// id via harness.abortSubmission(id, context, openChatId). While parked, withdraw the steer: it leaves the
// inbox at once, settles unanswered, and never reaches the transcript or the model, while the follow-up
// queued behind it still lands. A withdrawal scoped to another conversation is not_found and changes nothing.
test("a queued steer deleted by id never joins the run; the follow-up behind it still lands", async () => {
	const dir = mkdtempSync(join(tmpdir(), "pdw-steer-delete-"));
	const faux = fauxProvider();
	const models = createModels();
	models.setProvider(faux.provider);
	const registry = createRegistry();
	registry.install(askExtension);
	const storage = await openNodeSqliteStorage(join(dir, "session.sqlite"));
	const harness = await Harness.open(storage, { models, registry }, BACKGROUND_CONTEXT);
	harness.resume();
	try {
		const model = faux.getModel();
		const root = await harness.root(BACKGROUND_CONTEXT, { agent: { model: { provider: model.provider, modelId: model.id } } });
		faux.setResponses([
			fauxAssistantMessage([fauxToolCall(ASK_TOOL, { question: "Which colour?", options: ["Red", "Blue"] }, { id: "c1" })], { stopReason: "toolUse" }),
			fauxAssistantMessage("Done, noted."),
			fauxAssistantMessage("Stairs later."),
		]);
		const watch = await root.watch(BACKGROUND_CONTEXT);
		watch.start(() => {});
		try {
			await root.submit({ type: "input", content: "pick a colour", whenBusy: "followUp" }, BACKGROUND_CONTEXT);
			const question = await waitFor(() => pendingQuestions(watch.value.docs)[0]);

			await root.submit({ type: "input", content: "ZZDELETE steer weather", whenBusy: "steer" }, BACKGROUND_CONTEXT);
			await root.submit({ type: "input", content: "ZZKEEP stairs followup", whenBusy: "followUp" }, BACKGROUND_CONTEXT);
			const queued = await waitFor(() => {
				const q = queuedMessages(watch.value.docs);
				return q.length === 2 ? q : undefined;
			});
			const [steer, followUp] = queued;
			assert.equal(steer.kind, "steer");
			assert.equal(typeof steer.id, "number", "the steer card carries its submission id");
			assert.equal(typeof followUp.id, "number", "the follow-up card carries its submission id");

			// Scoped to another conversation, the same id withdraws nothing.
			const other = await harness.createConversation({ ownership: { kind: "ownerless" } }, BACKGROUND_CONTEXT);
			assert.equal(await harness.abortSubmission(steer.id as unknown as SubmissionId, BACKGROUND_CONTEXT, other.id), "not_found");
			assert.equal(queuedMessages(watch.value.docs).length, 2, "both messages are still queued");

			// The delete itself: aborted at once, out of the inbox, settled unanswered.
			assert.equal(await harness.abortSubmission(steer.id as unknown as SubmissionId, BACKGROUND_CONTEXT, root.id), "aborted");
			await waitFor(() => (queuedMessages(watch.value.docs).length === 1 ? true : undefined));
			assert.deepEqual(queuedMessages(watch.value.docs).map((q) => q.text), ["ZZKEEP stairs followup"], "only the follow-up remains queued");
			const deleted = await (await harness.submission(steer.id as unknown as SubmissionId, BACKGROUND_CONTEXT))?.status(BACKGROUND_CONTEXT);
			assert.equal(deleted?.status, "unanswered");
			assert.equal((deleted as { reason?: unknown } | undefined)?.reason, "aborted");
			assert.equal(await harness.abortSubmission(steer.id as unknown as SubmissionId, BACKGROUND_CONTEXT, root.id), "settled", "deleting again is a settled no-op");

			const result = await harness.signal(question.taskId as unknown as TaskId, AnswerSignal, question.key, { text: "Blue" }, BACKGROUND_CONTEXT);
			assert.equal(result, "delivered");

			await waitFor(() => (JSON.stringify(watch.value.entries).includes("Stairs later.") ? true : undefined));
			await waitFor(() => (queuedMessages(watch.value.docs).length === 0 ? true : undefined));
			const entries = JSON.stringify(watch.value.entries);
			assert.equal(entries.split("ZZDELETE steer weather").length - 1, 0, "the deleted steer never reaches the transcript");
			assert.equal(entries.split("ZZKEEP stairs followup").length - 1, 1, "the follow-up behind it is recorded exactly once");
		} finally {
			await watch.stop();
		}
	} finally {
		await harness.close(BACKGROUND_CONTEXT);
	}
});

async function waitFor<T>(read: () => T | undefined, ms = 15000): Promise<T> {
	const end = Date.now() + ms;
	for (;;) {
		const v = read();
		if (v !== undefined) return v;
		if (Date.now() > end) throw new Error("timed out waiting");
		await new Promise((r) => setTimeout(r, 50));
	}
}

test("a queued steer and follow-up are visible in pi.inbox while parked, then leave as their entries land", async () => {
	const dir = mkdtempSync(join(tmpdir(), "pdw-steer-queued-"));
	const faux = fauxProvider();
	const models = createModels();
	models.setProvider(faux.provider);
	const registry = createRegistry();
	registry.install(askExtension);
	const storage = await openNodeSqliteStorage(join(dir, "session.sqlite"));
	const harness = await Harness.open(storage, { models, registry }, BACKGROUND_CONTEXT);
	harness.resume();
	try {
		const model = faux.getModel();
		const root = await harness.root(BACKGROUND_CONTEXT, { agent: { model: { provider: model.provider, modelId: model.id } } });
		faux.setResponses([
			fauxAssistantMessage([fauxToolCall(ASK_TOOL, { question: "Which colour?", options: ["Red", "Blue"] }, { id: "c1" })], { stopReason: "toolUse" }),
			fauxAssistantMessage("Done, noted."),
			fauxAssistantMessage("Stairs later."),
		]);
		const watch = await root.watch(BACKGROUND_CONTEXT);
		watch.start(() => {});
		try {
			await root.submit({ type: "input", content: "pick a colour", whenBusy: "followUp" }, BACKGROUND_CONTEXT);
			const question = await waitFor(() => pendingQuestions(watch.value.docs)[0]);

			// The run is parked in the tool step: a steer and a follow-up sent now must show as queued.
			await root.submit({ type: "input", content: "Also mention the weather", whenBusy: "steer" }, BACKGROUND_CONTEXT);
			await root.submit({ type: "input", content: "And mention stairs", whenBusy: "followUp" }, BACKGROUND_CONTEXT);
			const queued = await waitFor(() => {
				const q = queuedMessages(watch.value.docs);
				return q.length === 2 ? q : undefined;
			});
			assert.deepEqual(
				queued.map((q) => [q.kind, q.text]),
				[["steer", "Also mention the weather"], ["followUp", "And mention stairs"]],
				"both queued messages are visible while the run is parked, steer first",
			);

			const result = await harness.signal(question.taskId as unknown as TaskId, AnswerSignal, question.key, { text: "Blue" }, BACKGROUND_CONTEXT);
			assert.equal(result, "delivered");

			// The steer joins this run; the follow-up gets its own run after. Both entries land exactly once.
			await waitFor(() => (JSON.stringify(watch.value.entries).includes("Stairs later.") ? true : undefined));
			await waitFor(() => (queuedMessages(watch.value.docs).length === 0 ? true : undefined));
			const entries = JSON.stringify(watch.value.entries);
			assert.equal(entries.split("Also mention the weather").length - 1, 1, "the steer is recorded exactly once");
			assert.equal(entries.split("And mention stairs").length - 1, 1, "the follow-up is recorded exactly once");
		} finally {
			await watch.stop();
		}
	} finally {
		await harness.close(BACKGROUND_CONTEXT);
	}
});

// The owner-visible bug: a user follow-up queued behind a run strands when that run fails.
// Pi Durable's default afterFailedRun is "keep", so the failed run leaves the follow-up in
// pi.inbox with no live run and no boundary coming; the server drain must see ordinary user
// items, not only delegate reports. The drain itself is a continue, simulated here exactly as
// the server submits it when the predicate fires.
test("a user follow-up stranded by a failed run drains on a continue", async () => {
	const dir = mkdtempSync(join(tmpdir(), "pdw-steer-stranded-"));
	const faux = fauxProvider();
	const models = createModels();
	models.setProvider(faux.provider);
	const registry = createRegistry();
	registry.install(askExtension);
	const storage = await openNodeSqliteStorage(join(dir, "session.sqlite"));
	const harness = await Harness.open(storage, { models, registry }, BACKGROUND_CONTEXT);
	harness.resume();
	try {
		const model = faux.getModel();
		const root = await harness.root(BACKGROUND_CONTEXT, { agent: { model: { provider: model.provider, modelId: model.id } } });
		faux.setResponses([
			fauxAssistantMessage([fauxToolCall(ASK_TOOL, { question: "Which colour?", options: ["Red", "Blue"] }, { id: "c1" })], { stopReason: "toolUse" }),
			// Non-retryable, non-overflow error text: the run fails at once instead of sleeping in retry.
			fauxAssistantMessage("ZZ wobble", { stopReason: "error", errorMessage: "ZZ wobble" }),
			fauxAssistantMessage("Stairs later."),
		]);
		const watch = await root.watch(BACKGROUND_CONTEXT);
		watch.start(() => {});
		try {
			await root.submit({ type: "input", content: "pick a colour", whenBusy: "followUp" }, BACKGROUND_CONTEXT);
			const question = await waitFor(() => pendingQuestions(watch.value.docs)[0]);

			await root.submit({ type: "input", content: "ZZSTRANDED stairs followup", whenBusy: "followUp" }, BACKGROUND_CONTEXT);
			await waitFor(() => (queuedMessages(watch.value.docs).length === 1 ? true : undefined));

			const result = await harness.signal(question.taskId as unknown as TaskId, AnswerSignal, question.key, { text: "Blue" }, BACKGROUND_CONTEXT);
			assert.equal(result, "delivered");

			// The next response errors: the run fails and (afterFailedRun "keep") leaves the
			// follow-up in pi.inbox with no live run — stranded, exactly the reported state.
			await waitFor(() => {
				const live = watch.value.docs["pi.live"] as { run?: unknown } | undefined;
				return live && live.run === undefined && queuedMessages(watch.value.docs).length === 1 ? true : undefined;
			});
			assert.equal(hasStrandedQueuedMessage(watch.value.docs), true, "the server drain predicate sees the stranded user follow-up");
			assert.deepEqual(queuedMessages(watch.value.docs).map((q) => q.text), ["ZZSTRANDED stairs followup"]);

			// The server's drain submits a continue: queued items place first and the agent answers it.
			await root.submit({ type: "continue" }, BACKGROUND_CONTEXT);
			await waitFor(() => (JSON.stringify(watch.value.entries).includes("Stairs later.") ? true : undefined));
			await waitFor(() => (queuedMessages(watch.value.docs).length === 0 ? true : undefined));
			const entries = JSON.stringify(watch.value.entries);
			assert.equal(entries.split("ZZSTRANDED stairs followup").length - 1, 1, "the stranded follow-up is recorded exactly once");
		} finally {
			await watch.stop();
		}
	} finally {
		await harness.close(BACKGROUND_CONTEXT);
	}
});
