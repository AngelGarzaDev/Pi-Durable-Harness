// SQ2: queuedMessages() extracts steer/follow-up inputs waiting in pi.inbox, and a queued message leaves
// the inbox in the same step its transcript entry appears (one commit), so the browser card never duplicates.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRegistry, Harness, type SubmissionId, type TaskId } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { ASK_TOOL, AnswerSignal, askExtension, pendingQuestions } from "../src/agent/ask.ts";
import { DELEGATE_REPORT_PREFIX, hasStrandedQueuedMessage, queuedMessages, queuedSteerNowText, type QueuedMessage } from "../src/agent/steer.ts";
import { ExplicitStopSettings } from "../src/chats/explicit-stop.ts";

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

// A background delegate's reporter post (delegateReportText in src/extensions/delegate/tool.ts) is tagged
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
	registry.install(askExtension());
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
	registry.install(askExtension());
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
	registry.install(askExtension());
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

// Card 2E (bug 6): Stop must not let the stranded-queue drain restart a run on messages the
// user queued during the run it just stopped. The server's Stop handler is `active.abort(context)`
// (src/server.ts, msg.type === "abort"), mirrored here as root.abort(BACKGROUND_CONTEXT). Ordinary
// user inputs carry no onAbort:"keep" (only delegate reports do, src/extensions/delegate/tool.ts), so pi-durable
// withdraws them on abort: both submissions settle unanswered/aborted, the inbox empties,
// hasStrandedQueuedMessage stays false (no drain/continue fires), and neither marker reaches the
// transcript. If queued items SURVIVE the abort instead, this test fails by design — that outcome
// (bug reproduced) is the evidence for a separate follow-up card, not a semantics change here.
test("Stop (root.abort) withdraws queued steer+followUp: both settled, queue empty, nothing stranded, markers absent", async () => {
	const dir = mkdtempSync(join(tmpdir(), "pdw-steer-stop-"));
	const faux = fauxProvider();
	const models = createModels();
	models.setProvider(faux.provider);
	const registry = createRegistry();
	registry.install(askExtension());
	const storage = await openNodeSqliteStorage(join(dir, "session.sqlite"));
	const harness = await Harness.open(storage, { models, registry }, BACKGROUND_CONTEXT);
	harness.resume();
	try {
		const model = faux.getModel();
		const root = await harness.root(BACKGROUND_CONTEXT, { agent: { model: { provider: model.provider, modelId: model.id } } });
		faux.setResponses([
			fauxAssistantMessage([fauxToolCall(ASK_TOOL, { question: "Which colour?", options: ["Red", "Blue"] }, { id: "c1" })], { stopReason: "toolUse" }),
			fauxAssistantMessage("Done, noted."),
		]);
		const watch = await root.watch(BACKGROUND_CONTEXT);
		watch.start(() => {});
		try {
			await root.submit({ type: "input", content: "pick a colour", whenBusy: "followUp" }, BACKGROUND_CONTEXT);
			const question = await waitFor(() => pendingQuestions(watch.value.docs)[0]);
			assert.ok(question.taskId, "the run is parked on the ask question");

			const followUpMarker = "ZZSTOP6 queued followup weather";
			const steerMarker = "ZZSTOP6 queued steer stairs";
			await root.submit({ type: "input", content: followUpMarker, whenBusy: "followUp" }, BACKGROUND_CONTEXT);
			await root.submit({ type: "input", content: steerMarker, whenBusy: "steer" }, BACKGROUND_CONTEXT);
			const queued = await waitFor(() => {
				const q = queuedMessages(watch.value.docs);
				return q.length === 2 ? q : undefined;
			});
			const byText = new Map(queued.map((q) => [q.text, q]));
			const followUp = byText.get(followUpMarker);
			const steer = byText.get(steerMarker);
			assert.ok(followUp && typeof followUp.id === "number", "the queued followUp carries its submission id");
			assert.ok(steer && typeof steer.id === "number", "the queued steer carries its submission id");
			assert.equal(hasStrandedQueuedMessage(watch.value.docs), false, "while parked with a live run nothing is stranded");

			// Server Stop verbatim: src/server.ts `await active.abort(context)` for {type:"abort"}.
			await root.abort(BACKGROUND_CONTEXT);

			// Both queued submissions settle unanswered/aborted (withdrawn), not delivered.
			const settled = async (id: number) => {
				const sub = await harness.submission(id as unknown as SubmissionId, BACKGROUND_CONTEXT);
				const st = (await sub?.status(BACKGROUND_CONTEXT)) as { status?: unknown; reason?: unknown } | undefined;
				return st?.status === "unanswered" && st?.reason === "aborted" ? st : undefined;
			};
			const deadline = Date.now() + 15000;
			for (;;) {
				const [fu, st] = await Promise.all([settled(followUp.id as number), settled(steer.id as number)]);
				if (fu && st) break;
				if (Date.now() > deadline) throw new Error(`timed out waiting for queued submissions to settle withdrawn (followUp=${JSON.stringify(fu)}, steer=${JSON.stringify(st)})`);
				await new Promise((r) => setTimeout(r, 50));
			}

			await waitFor(() => (queuedMessages(watch.value.docs).length === 0 ? true : undefined));
			assert.equal(hasStrandedQueuedMessage(watch.value.docs), false, "no stranded queued message after Stop, so the server drain never fires");
			const entries = JSON.stringify(watch.value.entries);
			assert.equal(entries.split(followUpMarker).length - 1, 0, "the queued followUp never reaches the transcript");
			assert.equal(entries.split(steerMarker).length - 1, 0, "the queued steer never reaches the transcript");
		} finally {
			await watch.stop();
		}
	} finally {
		await harness.close(BACKGROUND_CONTEXT);
	}
});

// Card 3C helper: queuedSteerNowText returns the FULL server-side text for a queued submission id —
// the text the server resubmits as a steer. The browser card preview is truncated to 280 chars
// (public/views/steer-view.js), so a lookup returning the preview would silently lose the tail.
test("queuedSteerNowText returns the full >280-char text by id and null for unknown/delegate/garbage", () => {
	const long = "ZZSTEERNOW steer now please " + "x".repeat(300) + " ZZSTEERNOWTAIL";
	assert.ok(long.length > 280 && long.endsWith("ZZSTEERNOWTAIL"), "fixture is a >280-char text ending in the tail marker");
	const queued: QueuedMessage[] = [
		{ text: "short steer", kind: "steer", id: 51 },
		{ text: long, kind: "followUp", id: 52 },
		{ text: "[Background subagent researcher finished] Run run-t1.\n\nANSWER", kind: "followUp", delegateReport: true },
	];
	assert.equal(queuedSteerNowText(queued, 52), long, "the full text by id, tail marker intact");
	assert.equal(queuedSteerNowText(queued, 51), "short steer");
	assert.equal(queuedSteerNowText(queued, 999), null, "unknown id");
	assert.equal(queuedSteerNowText(queued, 0), null);
	// Delegate-report-shaped items carry no id, so no id lookup can ever reach them: the id the
	// inbox item had internally is withheld by queuedMessages and does not resolve here.
	const fromDocs = queuedMessages(docs({ items: [{ id: 61, mode: "followUp", content: "[Background subagent researcher finished] Run run-t1." }] }));
	assert.equal(fromDocs[0].delegateReport, true);
	assert.equal(fromDocs[0].id, undefined);
	assert.equal(queuedSteerNowText(fromDocs, 61), null, "a delegate report is unreachable by id");
	// Garbage in, null out — never throws.
	const garbage = (v: unknown) => v as QueuedMessage[];
	assert.equal(queuedSteerNowText(garbage(undefined), 52), null);
	assert.equal(queuedSteerNowText(garbage(null), 52), null);
	assert.equal(queuedSteerNowText(garbage("junk"), 52), null);
	assert.equal(queuedSteerNowText(garbage(42), 52), null);
	assert.equal(queuedSteerNowText(garbage({}), 52), null);
	assert.equal(queuedSteerNowText(garbage([null, "x", 7, { text: "no id", kind: "steer" }]), 52), null);
	assert.equal(queuedSteerNowText(garbage([null, { text: long, kind: "followUp", id: 52 }]), 52), long, "odd entries are skipped, a real match still resolves");
	assert.equal(queuedSteerNowText(queued, "52" as unknown as number), null, "a string id never matches");
	assert.equal(queuedSteerNowText(queued, Number.NaN), null);
});

// Card 3C faux integration, mirroring the server handler steps at harness level (queuedSteerNowText ->
// harness.abortSubmission scoped to the open chat -> only on "aborted", root.submit the full text as a
// steer): a >280-char follow-up promotes exactly once with its tail marker intact, the follow-up behind
// it still lands after it, the original submission settles unanswered/aborted, and a second promote
// attempt is a no-op (helper null, abort "settled") rather than a duplicate delivery.
test("steer-now promotes a queued follow-up once with its full text; a second promote is a no-op", async () => {
	const dir = mkdtempSync(join(tmpdir(), "pdw-steer-now-"));
	const faux = fauxProvider();
	const models = createModels();
	models.setProvider(faux.provider);
	const registry = createRegistry();
	registry.install(askExtension());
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

			const longA = "ZZSTEERNOW steer now please " + "y".repeat(300) + " ZZSTEERNOWTAIL";
			assert.ok(longA.length > 280 && longA.endsWith("ZZSTEERNOWTAIL"), "fixture A is a >280-char text ending in the tail marker");
			const textB = "ZZSTEERNOWB stairs followup";
			await root.submit({ type: "input", content: longA, whenBusy: "followUp" }, BACKGROUND_CONTEXT);
			await root.submit({ type: "input", content: textB, whenBusy: "followUp" }, BACKGROUND_CONTEXT);
			const queued = await waitFor(() => {
				const q = queuedMessages(watch.value.docs);
				return q.length === 2 ? q : undefined;
			});
			const [a, b] = queued;
			assert.equal(a.kind, "followUp");
			assert.equal(a.text, longA);
			assert.equal(typeof a.id, "number", "follow-up A carries its submission id");
			assert.equal(b.text, textB);
			assert.equal(typeof b.id, "number", "follow-up B carries its submission id");

			// Scoped to another conversation, the same id withdraws nothing and A stays queued.
			const other = await harness.createConversation({ ownership: { kind: "ownerless" } }, BACKGROUND_CONTEXT);
			assert.equal(await harness.abortSubmission(a.id as unknown as SubmissionId, BACKGROUND_CONTEXT, other.id), "not_found");
			assert.ok(queuedMessages(watch.value.docs).some((q) => q.id === a.id), "A is still queued after the foreign-scope attempt");

			// The promote itself, mirroring the server handler: full server-side text by id, withdraw
			// scoped to this chat, and resubmit as a steer only on "aborted".
			const text = queuedSteerNowText(queuedMessages(watch.value.docs), a.id as number);
			assert.equal(text, longA, "the promote resubmits the full text, tail marker intact");
			const result = await harness.abortSubmission(a.id as unknown as SubmissionId, BACKGROUND_CONTEXT, root.id);
			assert.equal(result, "aborted");
			await root.submit({ type: "input", content: text as string, whenBusy: "steer" }, BACKGROUND_CONTEXT);

			// The original A submission is out of the inbox (the resubmitted steer is a new
			// submission carrying the same full text); B is still queued behind it.
			const afterPromote = await waitFor(() => {
				const q = queuedMessages(watch.value.docs);
				return !q.some((x) => x.id === a.id) && q.some((x) => x.text === textB) && q.filter((x) => x.text === longA).length === 1 ? q : undefined;
			});
			assert.equal(afterPromote.find((q) => q.text === textB)?.id, b.id, "B is still queued under its original id");

			// A second promote of the original id is a no-op: the helper no longer resolves it and
			// the withdrawal reports settled, so the handler would return without resubmitting.
			assert.equal(queuedSteerNowText(queuedMessages(watch.value.docs), a.id as number), null, "second promote: the original id is no longer queued");
			assert.equal(await harness.abortSubmission(a.id as unknown as SubmissionId, BACKGROUND_CONTEXT, root.id), "settled", "second promote: the original submission already settled");
			const aStatus = await (await harness.submission(a.id as unknown as SubmissionId, BACKGROUND_CONTEXT))?.status(BACKGROUND_CONTEXT);
			assert.equal(aStatus?.status, "unanswered");
			assert.equal((aStatus as { reason?: unknown } | undefined)?.reason, "aborted");

			const answer = await harness.signal(question.taskId as unknown as TaskId, AnswerSignal, question.key, { text: "Blue" }, BACKGROUND_CONTEXT);
			assert.equal(answer, "delivered");

			await waitFor(() => (JSON.stringify(watch.value.entries).includes("Stairs later.") ? true : undefined));
			await waitFor(() => (queuedMessages(watch.value.docs).length === 0 ? true : undefined));
			const entries = JSON.stringify(watch.value.entries);
			assert.equal(entries.split(longA).length - 1, 1, "A's full >280-char text is recorded exactly once");
			assert.equal(entries.split("ZZSTEERNOWTAIL").length - 1, 1, "the tail marker landed exactly once (no truncated duplicate)");
			assert.equal(entries.split(textB).length - 1, 1, "B is recorded exactly once");
			assert.ok(entries.indexOf(longA) < entries.indexOf(textB), "B lands after the promoted A");

			// After everything settles the second promote is still a no-op and nothing duplicates.
			assert.equal(queuedSteerNowText(queuedMessages(watch.value.docs), a.id as number), null);
			assert.equal(await harness.abortSubmission(a.id as unknown as SubmissionId, BACKGROUND_CONTEXT, root.id), "settled");
			assert.equal(JSON.stringify(watch.value.entries).split(longA).length - 1, 1, "A's count stays 1 after settling");
		} finally {
			await watch.stop();
		}
	} finally {
		await harness.close(BACKGROUND_CONTEXT);
	}
});

// Card 3C source pin: the server handler resubmits the full server-side queued text as a steer.
// The segment is the handler branch alone, so a truncated client preview can never sneak in there.
test("server queued-steer-now handler resubmits the full server-side text as a steer, never the client preview", () => {
	const handlers = readFileSync(join(import.meta.dirname, "..", "src", "ws", "handlers-chat.ts"), "utf8");
	// F1 flip: union-carries pins read shared/protocol.ts; handler pins below stay on src/server.ts.
	// PR2-2 flip: the branch moved verbatim to handleQueuedSteerNow in src/ws/handlers-chat.ts, so
	// the segment anchors are the handler function names and the receivers are socket./ctx.
	const protocol = readFileSync(join(import.meta.dirname, "..", "shared", "protocol.ts"), "utf8");
	assert.match(protocol, /\| \{ type: "chat\.queued-steer-now"; id: number \}/, "the WS union carries chat.queued-steer-now beside chat.queued-delete");
	const start = handlers.indexOf("handleQueuedSteerNow");
	assert.ok(start >= 0, "the queued-steer-now handler exists");
	const end = handlers.indexOf("handleQueuedDeliverNow", start);
	assert.ok(end > start, "the queued-steer-now handler ends before the deliver-now handler");
	const segment = handlers.slice(start, end);
	// Arch C3b flip: the queued list now comes from the shared watch entry's current docs
	// (socket.currentDocs()) instead of the removed per-socket watch variable; same server-side list.
	assert.match(segment, /queuedSteerNowText\(queuedMessages\(socket\.currentDocs\(\)\), msg\.id\)/, "the resubmitted text comes from the server-side queued list");
	assert.match(segment, /abortSubmission\(msg\.id as unknown as SubmissionId, context, socket\.active\.id\)/, "the withdrawal is scoped to the open chat");
	assert.match(segment, /result !== "aborted"/, "only an aborted withdrawal resubmits; settled/not_found is a no-op");
	assert.match(segment, /whenBusy: "steer"/, "the resubmit is a steer");
	assert.doesNotMatch(segment, /queuedPreview/, "the truncated client preview is never resubmitted");
});

// Card 2D source pins (bug 12): when the steer-now resubmit throws after a successful abort, the
// handler returns the full server-side text in the error's restoreText so the browser can put it back
// in the composer; app.js applies it via restoredComposerValue. Only the resubmit is wrapped — the
// abortSubmission call stays outside the try, so an abort throw keeps the generic error path (the
// item is still queued and its card remains; restoring then would duplicate it on the next send).
test("server steer-now catch returns restoreText with the full text, and app.js restores it into #msg", () => {
	// PR2-2 flip: the branch moved verbatim to handleQueuedSteerNow in src/ws/handlers-chat.ts
	// (function-name anchors, socket./ctx. receivers); the ordering assertions are unchanged.
	const handlers = readFileSync(join(import.meta.dirname, "..", "src", "ws", "handlers-chat.ts"), "utf8");
	const start = handlers.indexOf("handleQueuedSteerNow");
	assert.ok(start >= 0, "the queued-steer-now handler exists");
	const end = handlers.indexOf("handleQueuedDeliverNow", start);
	assert.ok(end > start, "the queued-steer-now handler ends before the deliver-now handler");
	const segment = handlers.slice(start, end);
	const abortAt = segment.indexOf("abortSubmission(msg.id as unknown as SubmissionId, context, socket.active.id)");
	const tryAt = segment.indexOf("try {", abortAt);
	const submitAt = segment.indexOf('socket.active.submit({ type: "input", content: text, whenBusy: "steer", entry: { kind: "pi.user", data: { whenBusy: "steer" } } }', tryAt);
	const catchAt = segment.indexOf("catch {", submitAt);
	assert.ok(abortAt >= 0, "the scoped abortSubmission call is present");
	assert.ok(tryAt > abortAt, "the try starts after the abort (an abort throw is not caught here)");
	assert.ok(submitAt > tryAt, "the resubmit is inside the try");
	assert.ok(catchAt > submitAt, "the catch follows the resubmit");
	assert.match(segment, /result !== "aborted"/, "settled/not_found stays a silent no-op before the try");
	assert.match(segment, /Steer now could not be sent — your message has been restored in the composer below\./, "the catch sends the restore message");
	assert.match(segment, /restoreText: text/, "the catch returns the full server-side text as restoreText");
	assert.match(segment, /sendResult\(socket, false, \{ error:/, "the catch sends a plain result message");
	assert.doesNotMatch(segment, /queuedPreview/, "the truncated client preview is never restored");

	const app = readFileSync(join(import.meta.dirname, "..", "public", "app.js"), "utf8");
	assert.match(app, /restoredComposerValue/, "app.js imports/uses the merge helper");
	// PR7-5 flip (same-strength): dispatch is HANDLERS + named handler fns now; anchors are fn names.
	const errStart = app.indexOf("function onGenericResultError(msg)");
	assert.ok(errStart >= 0, "the generic error branch exists");
	const errEnd = app.indexOf("const HANDLERS", errStart);
	assert.ok(errEnd > errStart, "the generic error branch ends before chat-instructions");
	const errSegment = app.slice(errStart, errEnd);
	assert.match(errSegment, /typeof msg\.restoreText === "string" && msg\.restoreText/, "only a non-empty string restoreText is applied");
	assert.match(errSegment, /input\.value = restoredComposerValue\(input\.value, msg\.restoreText\)/, "the restored text is merged into the #msg composer value");
	assert.match(errSegment, /growInput\(\)/, "the composer is regrown after restoring");
	assert.match(errSegment, /input\.focus\(\)/, "the composer is focused after restoring");
});

// Bug E predicate matrix: an explicit Stop gates the stranded drain outright. Stranded (no live run +
// a queued input) drains only when not stopped; a live run or an empty queue is never stranded either way.
test("hasStrandedQueuedMessage: explicitlyStopped suppresses a stranded queue, live/empty stays false", () => {
	const report = { id: 41, mode: "steer", content: "[Background subagent researcher finished] Run run-t1.\n\nANSWER" };
	const mine = { id: 43, mode: "followUp", content: "my own queued follow-up" };
	const withLive = (live: unknown, items: unknown[]) => ({ "pi.live": live, "pi.inbox": { items } }) as Record<string, unknown>;
	const strandedReport = withLive({}, [report]);
	const strandedMine = withLive({}, [mine]);
	const liveRun = withLive({ run: {} }, [report]);
	const afterRun = withLive({ run: { afterRun: {} } }, [mine]);
	const empty = withLive({}, []);
	const noLiveDoc = docs({ items: [report] });
	// Stranded x not stopped: drains (the failed-run case this predicate was built for).
	assert.equal(hasStrandedQueuedMessage(strandedReport), true);
	assert.equal(hasStrandedQueuedMessage(strandedReport, false), true);
	assert.equal(hasStrandedQueuedMessage(strandedMine, false), true);
	// Stranded x stopped: held on purpose, never drained.
	assert.equal(hasStrandedQueuedMessage(strandedReport, true), false);
	assert.equal(hasStrandedQueuedMessage(strandedMine, true), false);
	// Not stranded stays not stranded on both sides of the gate.
	for (const d of [liveRun, afterRun, empty, noLiveDoc]) {
		assert.equal(hasStrandedQueuedMessage(d, false), false);
		assert.equal(hasStrandedQueuedMessage(d, true), false);
	}
	assert.equal(hasStrandedQueuedMessage(undefined, true), false);
	assert.equal(hasStrandedQueuedMessage(docs("junk"), true), false);
});

// Bug E held flag: only a delegate report viewed while held carries held:true (and still no id);
// the unheld shape is byte-for-byte the old shape — existing deep-equal pins stay green unmodified.
test("queuedMessages held=true tags only delegate reports; held=false/absent keeps the old shape", () => {
	const reportText = "[Background subagent researcher finished] Run run-t1.\n\nANSWER";
	const d = docs({
		items: [
			{ id: 21, mode: "followUp", content: reportText },
			{ id: 22, mode: "followUp", content: "my own follow-up" },
			{ id: 23, mode: "steer", content: "[Background subagent oracle timeout] Run run-t2." },
		],
	});
	const unheld = [
		{ text: reportText, kind: "followUp", delegateReport: true },
		{ text: "my own follow-up", kind: "followUp", id: 22 },
		{ text: "[Background subagent oracle timeout] Run run-t2.", kind: "steer", delegateReport: true },
	];
	assert.deepEqual(queuedMessages(d), unheld, "default (no held arg) is the old shape, no held key anywhere");
	assert.deepEqual(queuedMessages(d, false), unheld, "held=false is the old shape");
	for (const q of queuedMessages(d, false)) assert.equal("held" in q, false, "no held key is added when not held");
	assert.deepEqual(queuedMessages(d, true), [
		{ text: reportText, kind: "followUp", delegateReport: true, held: true },
		{ text: "my own follow-up", kind: "followUp", id: 22 },
		{ text: "[Background subagent oracle timeout] Run run-t2.", kind: "steer", delegateReport: true, held: true },
	], "held=true tags delegate reports only; a user message in the same inbox is unchanged");
	const heldQueue = queuedMessages(d, true);
	assert.equal(heldQueue[0].id, undefined, "a held report still carries no submission id");
	assert.equal("id" in heldQueue[0], false);
	// Held with no delegate report queued: nothing gains the flag.
	const mineOnly = docs({ items: [{ id: 9, mode: "steer", content: "mine" }] });
	assert.deepEqual(queuedMessages(mineOnly, true), [{ text: "mine", kind: "steer", id: 9 }]);
});

// Bug E harness simulation, mirroring the server steps at harness level (ExplicitStopSettings +
// root.abort + the gated predicate + a simulated Deliver now = clear + continue): a delegate report
// admitted with onAbort:"keep" (exactly the reporter shape in src/extensions/delegate/tool.ts) survives the
// Stop in pi.inbox, is stranded by the bare predicate but held by the gated one, shows held:true
// with no id, and a deliver places it exactly once while the parent answers.
test("Stop keeps a queued delegate report held (not drained); simulated deliver places it exactly once", async () => {
	const dir = mkdtempSync(join(tmpdir(), "pdw-steer-explicit-stop-"));
	const stopsDir = mkdtempSync(join(tmpdir(), "pdw-explicit-stop-store-"));
	const explicitStops = new ExplicitStopSettings(stopsDir);
	const faux = fauxProvider();
	const models = createModels();
	models.setProvider(faux.provider);
	const registry = createRegistry();
	registry.install(askExtension());
	const storage = await openNodeSqliteStorage(join(dir, "session.sqlite"));
	const harness = await Harness.open(storage, { models, registry }, BACKGROUND_CONTEXT);
	harness.resume();
	try {
		const model = faux.getModel();
		const root = await harness.root(BACKGROUND_CONTEXT, { agent: { model: { provider: model.provider, modelId: model.id } } });
		faux.setResponses([
			fauxAssistantMessage([fauxToolCall(ASK_TOOL, { question: "Which colour?", options: ["Red", "Blue"] }, { id: "c1" })], { stopReason: "toolUse" }),
			fauxAssistantMessage("Done, noted."),
		]);
		const watch = await root.watch(BACKGROUND_CONTEXT);
		watch.start(() => {});
		try {
			await root.submit({ type: "input", content: "pick a colour", whenBusy: "followUp" }, BACKGROUND_CONTEXT);
			const question = await waitFor(() => pendingQuestions(watch.value.docs)[0]);
			assert.ok(question.taskId, "the run is parked on the ask question");

			// The reporter shape verbatim: a steer with onAbort:"keep" and a requestId, text starting
			// with DELEGATE_REPORT_PREFIX. Queued behind the parked run it is visible and id-less.
			const reportText = `${DELEGATE_REPORT_PREFIX}researcher finished] Run run-e1, child chat 7.\n\nZZE1 kept report answer`;
			await root.submit({ type: "input", content: reportText, whenBusy: "steer", onAbort: "keep", requestId: "delegate-report:run-e1" }, BACKGROUND_CONTEXT);
			const queuedBefore = await waitFor(() => {
				const q = queuedMessages(watch.value.docs);
				return q.length === 1 ? q : undefined;
			});
			assert.equal(queuedBefore[0].delegateReport, true);
			assert.equal(queuedBefore[0].id, undefined, "the kept report carries no submission id");
			assert.equal(hasStrandedQueuedMessage(watch.value.docs), false, "while parked with a live run nothing is stranded");

			// Server Stop verbatim: set the marker BEFORE root.abort (src/server.ts abort handler).
			explicitStops.set(root.id);
			await root.abort(BACKGROUND_CONTEXT);

			// The kept report survives the abort in pi.inbox with no live run: stranded by the bare
			// predicate, but the gated predicate (as the server drain calls it) holds it.
			await waitFor(() => (hasStrandedQueuedMessage(watch.value.docs) && queuedMessages(watch.value.docs).length === 1 ? true : undefined));
			assert.equal(explicitStops.isStopped(root.id), true, "the explicit-stop marker is set");
			assert.equal(hasStrandedQueuedMessage(watch.value.docs), true, "the bare predicate still sees the stranded report");
			assert.equal(hasStrandedQueuedMessage(watch.value.docs, true), false, "the gated predicate holds it");
			assert.equal(hasStrandedQueuedMessage(watch.value.docs, explicitStops.isStopped(root.id)), false, "the server drain gate holds it");
			const heldQueue = queuedMessages(watch.value.docs, true);
			assert.equal(heldQueue[0].text, reportText);
			assert.equal(heldQueue[0].delegateReport, true);
			assert.equal(heldQueue[0].held, true, "the held view tags the report");
			assert.equal(heldQueue[0].id, undefined, "the held report still carries no id");
			assert.equal("held" in queuedMessages(watch.value.docs)[0], false, "the unheld view is unchanged");
			// Count single-line substrings: JSON.stringify escapes the report's \n\n separator.
			assert.equal(JSON.stringify(watch.value.entries).split("ZZE1 kept report answer").length - 1, 0, "the held report has not been placed");

			// Simulated Deliver now, server order: clear the marker BEFORE the continue submit.
			explicitStops.clear(root.id);
			assert.equal(explicitStops.isStopped(root.id), false);
			assert.equal(hasStrandedQueuedMessage(watch.value.docs, explicitStops.isStopped(root.id)), true, "with the marker cleared the drain predicate fires again");
			await root.submit({ type: "continue" }, BACKGROUND_CONTEXT);

			await waitFor(() => (JSON.stringify(watch.value.entries).includes("Done, noted.") ? true : undefined));
			await waitFor(() => (queuedMessages(watch.value.docs).length === 0 ? true : undefined));
			const entries = JSON.stringify(watch.value.entries);
			assert.equal(entries.split("ZZE1 kept report answer").length - 1, 1, "the delivered report is recorded exactly once");
			assert.equal(entries.split(`${DELEGATE_REPORT_PREFIX}researcher finished] Run run-e1`).length - 1, 1, "the delivered report prefix lands exactly once");
			assert.equal(entries.split("Done, noted.").length - 1, 1, "the parent answers the delivered report exactly once");
		} finally {
			await watch.stop();
		}
	} finally {
		await harness.close(BACKGROUND_CONTEXT);
	}
});

// Bug E source pins: the server wiring in src/server.ts only. Segments are the handler branches
// alone (style of the steer-now pins above), so each shape is pinned where it must live.
test("server explicit-stop wiring: set-before-abort, clears only after a successful admit, deliver-now segment, gated views, prune", () => {
	const server = readFileSync(join(import.meta.dirname, "..", "src", "server.ts"), "utf8");
	// PR2-2 flip: submit/steer-now/deliver-now/abort moved verbatim to src/ws/handlers-chat.ts, so
	// those segments anchor on handler function names with socket./ctx. receivers; the schedule,
	// drain-gate and view-builder pins below stay on src/server.ts (same assertion strength).
	const handlers = readFileSync(join(import.meta.dirname, "..", "src", "ws", "handlers-chat.ts"), "utf8");
	// F1 flip: union-carries pins read shared/protocol.ts; handler pins below stay on src/server.ts.
	const protocol = readFileSync(join(import.meta.dirname, "..", "shared", "protocol.ts"), "utf8");
	const bootstrap = readFileSync(join(import.meta.dirname, "..", "src", "bootstrap.ts"), "utf8");
	// F5-2 flip: the store import + instantiation moved verbatim to src/bootstrap.ts (bootstrapPostHarness); server reads the instance via the ctx.explicitStops alias.
	// PR6 flip (same-strength): explicit-stop.ts moved src/ -> src/chats/, bootstrap spec becomes ./chats/explicit-stop.js.
	assert.match(bootstrap, /import \{ ExplicitStopSettings \} from "\.\/chats\/explicit-stop\.js"/, "the store is imported (bootstrap.ts)");
	// B3b flip: the server now passes the shared chat-state backend as the second constructor argument (one backend per dataDir, opened+migrated before any settings class), so the pin expects the two-argument form.
	assert.match(bootstrap, /new ExplicitStopSettings\(config\.dataDir, backend\)/, "the store is instantiated on config.dataDir + the shared backend (bootstrapPostHarness)");
	assert.match(protocol, /\| \{ type: "chat\.queued-deliver-now" \}/, "the WS union carries chat.queued-deliver-now beside chat.queued-steer-now");

	// Abort segment: the marker is set BEFORE the abort is awaited (the store never throws, so the
	// abort always proceeds — and a view racing the abort already sees the gate up).
	const abortStart = handlers.indexOf("handleAbort");
	assert.ok(abortStart >= 0, "the abort handler exists");
	const abortEnd = handlers.indexOf("handleFork", abortStart);
	const abortSegment = handlers.slice(abortStart, abortEnd);
	const setAt = abortSegment.indexOf("ctx.explicitStops.set(socket.active.id)");
	const abortAt = abortSegment.indexOf("await socket.active.abort(context)");
	assert.ok(setAt >= 0, "the abort handler sets the marker");
	assert.ok(abortAt > setAt, "the marker is set before socket.active.abort is awaited");

	// User submit segment: the clear follows the successful submit await (a throw never reaches it).
	const submitStart = handlers.indexOf("handleSubmit");
	const submitEnd = handlers.indexOf("handleQueuedDelete", submitStart);
	const submitSegment = handlers.slice(submitStart, submitEnd);
	const userSubmitAt = submitSegment.indexOf('socket.active.submit({ type: "input", content, whenBusy, ...(entry ? { entry } : {}) }');
	const userClearAt = submitSegment.indexOf("ctx.explicitStops.clear(socket.active.id)", userSubmitAt);
	assert.ok(userSubmitAt >= 0, "the user submit call is present");
	assert.ok(userClearAt > userSubmitAt, "the user-submit clear is after the successful submit");

	// Schedule submit: the clear follows the successful conv.submit inside submitSchedulePrompt.
	const schedStart = server.indexOf("async function submitSchedulePrompt");
	const schedEnd = server.indexOf("let scheduleTickRunning", schedStart);
	const schedSegment = server.slice(schedStart, schedEnd);
	const schedSubmitAt = schedSegment.indexOf("conv.submit(");
	const schedClearAt = schedSegment.indexOf("explicitStops.clear(rec.chatId)", schedSubmitAt);
	assert.ok(schedSubmitAt >= 0 && schedClearAt > schedSubmitAt, "the schedule clear is after the successful schedule submit");

	// Steer-now segment (steer-now .. deliver-now): the clear is inside the try, after the resubmit
	// await and before the catch — so the restoreText path (a resubmit throw) never clears.
	const steerStart = handlers.indexOf("handleQueuedSteerNow");
	const deliverStart = handlers.indexOf("handleQueuedDeliverNow", steerStart);
	assert.ok(steerStart >= 0 && deliverStart > steerStart, "the steer-now handler ends where deliver-now begins");
	const steerSegment = handlers.slice(steerStart, deliverStart);
	const steerSubmitAt = steerSegment.indexOf('socket.active.submit({ type: "input", content: text, whenBusy: "steer", entry: { kind: "pi.user", data: { whenBusy: "steer" } } }');
	const steerCatchAt = steerSegment.indexOf("catch {", steerSubmitAt);
	const steerClearAt = steerSegment.indexOf("ctx.explicitStops.clear(socket.active.id)", steerSubmitAt);
	assert.ok(steerSubmitAt >= 0, "the steer-now resubmit is present");
	assert.ok(steerClearAt > steerSubmitAt && steerClearAt < steerCatchAt, "the steer-now clear is after the resubmit and before the catch (restoreText never clears)");

	// Deliver-now segment (deliver-now .. abort): chat-scoped re-check (stopped + a queued delegate
	// report), clear BEFORE the continue, and no submission id anywhere in the branch.
	const deliverEnd = handlers.indexOf("handleAbort", deliverStart);
	assert.ok(deliverEnd > deliverStart, "the deliver-now handler ends before the abort handler");
	const deliverSegment = handlers.slice(deliverStart, deliverEnd);
	assert.match(deliverSegment, /ctx\.explicitStops\.isStopped\(socket\.active\.id\)/, "deliver-now re-checks the marker for the open chat");
	assert.match(deliverSegment, /\.some\(\(q\) => q\.delegateReport\)/, "deliver-now requires a still-queued delegate report");
	const deliverClearAt = deliverSegment.indexOf("ctx.explicitStops.clear(socket.active.id)");
	const continueAt = deliverSegment.indexOf('{ type: "continue" }');
	assert.ok(deliverClearAt >= 0 && continueAt > deliverClearAt, "the marker is cleared before the continue submit");
	assert.doesNotMatch(deliverSegment, /msg\.id/, "deliver-now is chat-scoped: no submission id in the branch");

	// Drain gate carries the marker.
	// Duplicated literal collapsed to single buildViewPayload: gated exactly once in the builder used by both sends.
	// BUG-E2 flip: the gated queued computation moved into the viewQueuedMessages helper (it also merges the
	// synthetic parked-reporter held card); the payload sends `queued: viewQueuedMessages(conv, value.docs)`.
	assert.match(server, /hasStrandedQueuedMessage\(docs, explicitStops\.isStopped\(conv\.id\)\)/, "the drain is gated on the marker");
	assert.equal(server.split("queuedMessages(docs, explicitStops.isStopped(conv.id))").length - 1, 1, "the shared view builder is gated exactly once");
	assert.match(server, /queued: viewQueuedMessages\(conv, value\.docs\)/, "the literal view-send prefix is kept");
	// BUG-E2: server-side pin for the synthetic parked-reporter held card shape (steer-view renders hand-made held items).
	assert.match(server, /kind: "steer", delegateReport: true, held: true/, "the synthetic held card carries the steer/delegateReport/held shape");
	assert.match(server, /Subagent response held — deliver it when ready/, "the synthetic held card text is the deliver prompt");

	// Prune: pruneChatMapsFor drops the markers for deleted chats.
	// F5-2 flip: pruneChatMapsFor moved to src/bootstrap.ts (ctx-parameterized export, last in file); slice targets bootstrap.ts.
	const pruneStart = bootstrap.indexOf("function pruneChatMapsFor");
	assert.ok(pruneStart >= 0, "pruneChatMapsFor exists");
	// Pin flipped for PR1-4: pruneChatMapsFor now delegates to chatState.forget(chatIds), which prunes explicitStops + codemodeNarrowed inside ChatStateStore.
	assert.match(bootstrap.slice(pruneStart), /chatState\.forget\(chatIds\)/, "pruneChatMapsFor prunes the markers");
});

test("WA-FIX gap 3: a steered input carrying entry data lands as pi.user tagged steer; a follow-up lands untagged", async () => {
	const dir = mkdtempSync(join(tmpdir(), "pdw-steer-entry-data-"));
	const faux = fauxProvider();
	const models = createModels();
	models.setProvider(faux.provider);
	const registry = createRegistry();
	registry.install(askExtension());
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
			// The exact draft shape the WS handlers build for a steer (WA-FIX gap 3).
			await root.submit({ type: "input", content: "ZZWA weather steer", whenBusy: "steer", entry: { kind: "pi.user", data: { whenBusy: "steer" } } }, BACKGROUND_CONTEXT);
			await root.submit({ type: "input", content: "ZZWA stairs followup", whenBusy: "followUp" }, BACKGROUND_CONTEXT);
			const result = await harness.signal(question.taskId as unknown as TaskId, AnswerSignal, question.key, { text: "Blue" }, BACKGROUND_CONTEXT);
			assert.equal(result, "delivered");
			await waitFor(() => (JSON.stringify(watch.value.entries).includes("Stairs later.") ? true : undefined));
			await waitFor(() => (queuedMessages(watch.value.docs).length === 0 ? true : undefined));
			const entries = watch.value.entries as unknown as { kind?: unknown; data?: { whenBusy?: unknown }; model?: unknown }[];
			const byText = (t: string) => entries.find((e) => JSON.stringify(e.model ?? "").includes(t));
			const steerEntry = byText("ZZWA weather steer");
			assert.ok(steerEntry, "the steered message lands as an entry");
			assert.equal(steerEntry.kind, "pi.user", "the steered entry stays a pi.user entry");
			assert.equal(steerEntry.data?.whenBusy, "steer", "the steered entry carries data.whenBusy");
			const followEntry = byText("ZZWA stairs followup");
			assert.ok(followEntry, "the follow-up lands as an entry");
			assert.notEqual(followEntry.data?.whenBusy, "steer", "the follow-up carries no steer data");
		} finally {
			await watch.stop();
		}
	} finally {
		await harness.close(BACKGROUND_CONTEXT);
	}
});

test("WA-FIX gap 3 statics: both steer submit sites pass entry data; follow-ups pass none", () => {
	const handlers = readFileSync(join(import.meta.dirname, "..", "src", "ws", "handlers-chat.ts"), "utf8");
	assert.match(handlers, /const entry = whenBusy === "steer" \? \{ kind: "pi\.user", data: \{ whenBusy: "steer" \} \} : undefined;/, "handleSubmit builds the steer entry only for steer submits");
	assert.match(handlers, /entry: \{ kind: "pi\.user", data: \{ whenBusy: "steer" \} \}/, "queued steer-now passes the steer entry");
});
