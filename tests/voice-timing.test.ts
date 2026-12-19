// Voice timing collector (PLAN V0-2): pure per-turn mark storage + one log line.
// The LINE format below is the frozen contract (prefix "voice-timing", space k=v).
import { test } from "node:test";
import assert from "node:assert/strict";
import { VoiceTimingCollector } from "../src/voice/timing.ts";

test("voice-timing: begin creates a record; mark is first-write-wins", () => {
	const c = new VoiceTimingCollector();
	const rec = c.begin(1, 42);
	assert.equal(rec.turnId, 1);
	assert.equal(rec.chatId, 42);
	assert.deepEqual(rec.marks, {});
	c.mark(1, 42, "speechEnd", 1000);
	c.mark(1, 42, "speechEnd", 9999); // ignored: first write wins
	assert.equal(rec.marks.speechEnd, 1000);
});

test("voice-timing: invalid timestamps are ignored", () => {
	const c = new VoiceTimingCollector();
	c.begin(2, null);
	c.mark(2, null, "speechEnd", Number.NaN);
	c.mark(2, null, "speechEnd", -5);
	c.mark(2, null, "speechEnd", Number.POSITIVE_INFINITY);
	c.mark(2, null, "transcriptReady", "1200" as unknown as number);
	const rec = c.take(2);
	assert.deepEqual(rec?.marks, {});
});

test("voice-timing: recordMarks applies valid fields and ignores the rest", () => {
	const c = new VoiceTimingCollector();
	c.recordMarks(3, "chat-a", {
		speechEnd: 1000,
		transcriptReady: 1250,
		runStarted: Number.NaN,
	} as never);
	c.recordMarks(3, "chat-a", null as never); // non-object: no-op, no throw
	c.recordMarks(3, "chat-a", 42 as never); // non-object: no-op, no throw
	const rec = c.take(3);
	assert.equal(rec?.marks.speechEnd, 1000);
	assert.equal(rec?.marks.transcriptReady, 1250);
	assert.equal(rec?.marks.runStarted, undefined);
});

test("voice-timing: take removes the record (second take is undefined)", () => {
	const c = new VoiceTimingCollector();
	c.begin(4, 1);
	assert.ok(c.take(4));
	assert.equal(c.take(4), undefined);
	assert.equal(c.take(999), undefined);
});

test("voice-timing: formatLine prints rounded stage deltas", () => {
	const c = new VoiceTimingCollector();
	c.recordMarks(7, 42, {
		speechEnd: 1000,
		transcriptReady: 1150,
		runStarted: 1200,
		firstModelText: 1400,
		firstTtsAudioByte: 1500,
		firstSoundPlayed: 1800,
	});
	const rec = c.take(7)!;
	assert.equal(
		c.formatLine(rec),
		"voice-timing turn=7 chat=42 speechToTranscriptMs=150 transcriptToRunMs=50 runToFirstTextMs=200 firstTextToTtsMs=100 ttsToSoundMs=300",
	);
});

test("voice-timing: missing marks render as -, null chat renders as -", () => {
	const c = new VoiceTimingCollector();
	c.mark(8, null, "speechEnd", 1000);
	const rec = c.take(8)!;
	assert.equal(
		c.formatLine(rec),
		"voice-timing turn=8 chat=- speechToTranscriptMs=- transcriptToRunMs=- runToFirstTextMs=- firstTextToTtsMs=- ttsToSoundMs=-",
	);
});

test("voice-timing: a later begin overwrites chatId on the live record", () => {
	const c = new VoiceTimingCollector();
	c.begin(9, 111);
	c.begin(9, 222);
	assert.equal(c.take(9)?.chatId, 222);
});

test("voice-timing: whitespace in a string chatId is flattened in the line", () => {
	const c = new VoiceTimingCollector();
	c.begin(10, "chat 1");
	assert.match(c.formatLine(c.take(10)!), /chat=chat_1 /);
});
