import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { KeepGoingSettings, KeepGoingStopTask, collectUserTextsNewestFirst, keepGoingYield } from "../src/agent/keep-going-hook.ts";
import { KEEP_GOING_STOP_KIND, KEEP_GOING_TEXT, countContinues } from "../src/agent/keep-going.ts";

test("keep-going is on by default for 1 round and saved per chat under keepGoing", () => {
	const dir = mkdtempSync(join(tmpdir(), "kg-"));
	const kg = new KeepGoingSettings(dir);
	// No entry yet: the new default applies to every chat.
	assert.equal(kg.isOn(7), true);
	assert.deepEqual(kg.get(7), { on: true, maxContinues: 1 });
	assert.equal(kg.isOn(8), true);
	kg.update(7, { maxContinues: 3 });
	assert.deepEqual(kg.get(7), { on: true, maxContinues: 3 });
	assert.equal(kg.update(7, { maxContinues: null }).maxContinues, 1, "clearing the limit returns to the 1-round default");
	assert.equal(kg.get(7).on, true);
});

test("a chat explicitly switched off stays off (the default does not override a choice)", () => {
	const dir = mkdtempSync(join(tmpdir(), "kg-"));
	const kg = new KeepGoingSettings(dir);
	kg.update(9, { on: false });
	assert.equal(kg.isOn(9), false);
	assert.deepEqual(kg.get(9), { on: false, maxContinues: 1 });
	kg.update(9, { on: true });
	assert.equal(kg.isOn(9), true);
});

test("keepGoingYield with no stored limit stops after 1 continue", () => {
	const texts = [KEEP_GOING_TEXT, "do it"];
	assert.deepEqual(keepGoingYield({ answer: "x", userTextsNewestFirst: texts }), { stop: "cap" });
	assert.deepEqual(keepGoingYield({ answer: "x", userTextsNewestFirst: ["do it"] }), { continue: KEEP_GOING_TEXT });
});

test("keepGoingYield continues an unfinished answer and stops at DONE", () => {
	assert.deepEqual(keepGoingYield({ answer: "half way", userTextsNewestFirst: ["do it"] }), { continue: KEEP_GOING_TEXT });
	assert.deepEqual(keepGoingYield({ answer: "all done\nDONE", userTextsNewestFirst: ["do it"] }), { stop: "done" });
});

test("keepGoingYield stops awaiting (no prod) when the answer asks the user", () => {
	assert.deepEqual(keepGoingYield({ answer: "What is the bug doing?", userTextsNewestFirst: ["help me troubleshoot a bug"] }), { stop: "awaiting" });
	assert.deepEqual(keepGoingYield({ answer: "**What is the bug doing?**", userTextsNewestFirst: ["help me troubleshoot a bug"] }), { stop: "awaiting" });
});

test("keepGoingYield counts continues from the transcript and stops at the cap", () => {
	const texts = [KEEP_GOING_TEXT, KEEP_GOING_TEXT, "do it"];
	assert.deepEqual(keepGoingYield({ answer: "x", userTextsNewestFirst: texts, maxContinues: 2 }), { stop: "cap" });
	assert.deepEqual(keepGoingYield({ answer: "x", userTextsNewestFirst: texts, maxContinues: 3 }), { continue: KEEP_GOING_TEXT });
});

// BUG-06: reading only the newest 50 entries missed the real request on a tool-heavy round, so the
// newest-first list was all continuations and the loop never stopped. The collector must page back
// until a non-continuation user text is in hand.
const userEntry = (text: string) => ({ kind: "pi.user", model: [{ content: text }] }) as never;
const otherEntry = { kind: "pi.assistant", model: [{ content: "noise" }] } as never;

test("collectUserTextsNewestFirst pages past a full page of continuations to the real request", async () => {
	const page1 = { items: [...Array.from({ length: 30 }, () => userEntry(KEEP_GOING_TEXT)), ...Array.from({ length: 20 }, () => otherEntry)], next: "c2" as never };
	const page2 = { items: [userEntry("do the thing"), userEntry(KEEP_GOING_TEXT), userEntry(KEEP_GOING_TEXT)] };
	const pages = [page1, page2];
	let calls = 0;
	const texts = await collectUserTextsNewestFirst(async () => pages[calls++] as never);
	assert.equal(calls, 2);
	assert.equal(texts.length, 33, "assistant entries are skipped, every user text is kept newest-first");
	assert.equal(texts[30], "do the thing");
	assert.equal(countContinues(texts), 30);
});

test("collectUserTextsNewestFirst stops at the first page when the real request is already there", async () => {
	let calls = 0;
	const fetchPage = async () => {
		calls++;
		return { items: [userEntry("real request"), userEntry(KEEP_GOING_TEXT)], next: "c2" as never } as never;
	};
	const texts = await collectUserTextsNewestFirst(fetchPage);
	assert.equal(calls, 1);
	assert.deepEqual(texts, ["real request", KEEP_GOING_TEXT]);
});

test("collectUserTextsNewestFirst returns everything when the history runs out", async () => {
	const pages = [
		{ items: Array.from({ length: 5 }, () => userEntry(KEEP_GOING_TEXT)), next: "c2" as never },
		{ items: Array.from({ length: 3 }, () => userEntry(KEEP_GOING_TEXT)) },
	];
	let calls = 0;
	const texts = await collectUserTextsNewestFirst(async () => pages[calls++] as never);
	assert.equal(calls, 2);
	assert.equal(texts.length, 8);
	assert.equal(countContinues(texts), 8);
});

test("KeepGoingStopTask.note admits the cap stop entry (kind + label text)", async () => {
	let admitted: unknown;
	const handle = {
		admit: async (_tx: unknown, op: unknown) => {
			admitted = op;
		},
	};
	const runtime = {
		conversationId: 7,
		conversation: async () => handle,
		commit: async (fn: (tx: unknown) => unknown) => fn({}),
	};
	const task = { input: { reason: "cap" } };
	const note = (KeepGoingStopTask as never as { definition: { phases: { note: (t: unknown, r: unknown, c: unknown) => Promise<unknown> } } }).definition.phases.note;
	const out = (await note(task, runtime, undefined)) as { status: string };
	assert.equal(out.status, "terminal");
	assert.deepEqual(admitted, {
		type: "write",
		entry: {
			kind: KEEP_GOING_STOP_KIND,
			data: { reason: "cap", text: "Stopped: the keep-going limit was reached. Send a message to continue." },
		},
	});
});

test("voice hold suspends keep-going without changing the persisted switch", () => {
	const dir = mkdtempSync(join(tmpdir(), "pdw-kg-hold-"));
	const kg = new KeepGoingSettings(dir);
	assert.equal(kg.effectiveOn(7), true);
	kg.setVoiceHold(7, true);
	assert.equal(kg.effectiveOn(7), false);
	assert.equal(kg.isOn(7), true);
	assert.deepEqual(kg.get(7), { on: true, maxContinues: 1 });
	kg.setVoiceHold(7, false);
	assert.equal(kg.effectiveOn(7), true);
	kg.update(9, { on: false });
	kg.setVoiceHold(9, true);
	assert.equal(kg.effectiveOn(9), false);
	kg.setVoiceHold(9, false);
	assert.equal(kg.effectiveOn(9), false);
});

test("voice holds are owned: releasing one socket does not clear another's hold", () => {
	const dir = mkdtempSync(join(tmpdir(), "pdw-kg-owner-"));
	const kg = new KeepGoingSettings(dir);
	const socketA = { id: "a" };
	const socketB = { id: "b" };
	kg.setVoiceHold(11, true, socketA);
	kg.setVoiceHold(11, true, socketB);
	kg.setVoiceHold(11, false, socketA);
	assert.equal(kg.effectiveOn(11), false);
	kg.clearVoiceHoldForOwner(socketB);
	assert.equal(kg.effectiveOn(11), true);
});
