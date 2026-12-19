// B2 server barge-in decision engine (src/voice/interrupt.ts): fake timers and
// fake transcripts drive confirm/cancel — acknowledgements never confirm, two
// real words or ~1 s of speech confirm, an empty/ack-only close or the 2 s
// timeout cancels, first decision wins, heard-text from timeline + played count.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
	InterruptController,
	heardNote,
	heardText,
	isAckOnly,
	realWordCount,
	type InterruptInfo,
} from "../src/voice/interrupt.ts";

interface DecisionRec {
	decision: string;
	info: InterruptInfo;
}

function makeEngine(opts: { confirmNote?: string } = {}) {
	const decisions: DecisionRec[] = [];
	const timers = new Map<number, { fn: () => void; ms: number; cleared: boolean }>();
	let nextId = 1;
	let confirmCalls = 0;
	let cancelCalls = 0;
	const engine = new InterruptController({
		sendDecision: (decision, info) => {
			decisions.push({ decision, info });
		},
		onConfirm: () => {
			confirmCalls++;
			return opts.confirmNote;
		},
		onCancel: () => {
			cancelCalls++;
		},
		setTimeoutFn: (fn, ms) => {
			const id = nextId++;
			timers.set(id, { fn, ms, cleared: false });
			return id as never;
		},
		clearTimeoutFn: (handle) => {
			const rec = timers.get(handle as unknown as number);
			if (rec) rec.cleared = true;
		},
	});
	const fireTimers = (): void => {
		for (const rec of [...timers.values()]) {
			if (!rec.cleared) {
				rec.cleared = true;
				rec.fn();
			}
		}
	};
	const armedMs = (): number[] => [...timers.values()].filter((r) => !r.cleared).map((r) => r.ms);
	return {
		engine,
		decisions,
		fireTimers,
		armedMs,
		counts: () => ({ confirmCalls, cancelCalls }),
	};
}

const SEC = 32000; // bytes of 16 kHz PCM16 per second

test("interrupt: >=2 real words in a partial confirm at once, with the old turnId; first decision wins", () => {
	const h = makeEngine();
	assert.equal(h.engine.begin(7, 42, 1500), true);
	assert.equal(h.engine.adoptTurn(9), true);
	h.engine.notePartial("please stop talking now", SEC / 2);
	assert.equal(h.decisions.length, 1);
	assert.equal(h.decisions[0].decision, "confirm");
	assert.deepEqual(h.decisions[0].info, { oldTurnId: 7, chatId: 42, playedSamples: 1500, bargeTurnId: 9 });
	assert.equal(h.engine.phase, "confirmed");
	h.engine.notePartial("more words here", SEC * 2);
	h.fireTimers();
	assert.equal(h.decisions.length, 1, "no second decision from later partials or the timer");
	assert.deepEqual(h.armedMs(), [], "the timeout was disarmed on confirm");
});

test("interrupt: acknowledgements only never confirm, however much speech; the 2 s timeout cancels", () => {
	const h = makeEngine();
	h.engine.begin(3, 42);
	h.engine.adoptTurn(4);
	assert.deepEqual(h.armedMs(), [2000]);
	h.engine.notePartial("yeah", SEC * 2);
	h.engine.notePartial("okay sure", SEC * 3);
	h.engine.noteSpeech(SEC * 4);
	assert.equal(h.decisions.length, 0);
	h.fireTimers();
	assert.deepEqual(h.decisions.map((d) => d.decision), ["cancel"]);
	assert.equal(h.decisions[0].info.oldTurnId, 3);
	assert.equal(h.counts().cancelCalls, 1);
});

test("interrupt: ~1 s of speech with no words confirms on duration alone", () => {
	const h = makeEngine();
	h.engine.begin(3, 42);
	h.engine.adoptTurn(4);
	h.engine.noteSpeech(SEC - 3200); // 900 ms: nothing yet
	assert.equal(h.decisions.length, 0);
	h.engine.noteSpeech(SEC); // 1 s
	assert.deepEqual(h.decisions.map((d) => d.decision), ["confirm"]);
});

test("interrupt: an ack-only close cancels; an empty close cancels even after long speech", () => {
	const h = makeEngine();
	h.engine.begin(3, 42);
	h.engine.adoptTurn(4);
	assert.equal(h.engine.noteClose("yeah", SEC / 2), "cancel");
	assert.deepEqual(h.decisions.map((d) => d.decision), ["cancel"]);

	const h2 = makeEngine();
	h2.engine.begin(3, 42);
	h2.engine.adoptTurn(4);
	assert.equal(h2.engine.noteClose("", SEC * 2), "cancel", "empty close cancels (duration confirm only fires while the turn is open)");
});

test("interrupt: a close with >=2 real words confirms before turn.closed; a timed-out window never resends", () => {
	const h = makeEngine();
	h.engine.begin(3, 42);
	h.engine.adoptTurn(4);
	assert.equal(h.engine.noteClose("stop that", SEC / 4), "confirm");
	assert.deepEqual(h.decisions.map((d) => d.decision), ["confirm"]);

	const h2 = makeEngine();
	h2.engine.begin(3, 42);
	h2.engine.adoptTurn(4);
	h2.fireTimers(); // 2 s timeout: cancel
	assert.equal(h2.engine.noteClose("some real words", SEC), "cancel");
	assert.equal(h2.decisions.length, 1, "the close does not send a second decision");
});

test("interrupt: playback.resumed settles silently (no decision is ever sent for the window)", () => {
	const h = makeEngine();
	h.engine.begin(3, 42);
	h.engine.adoptTurn(4);
	assert.equal(h.engine.noteResumed(3), true);
	h.fireTimers();
	assert.equal(h.engine.noteClose("real words here", SEC), "cancel");
	assert.deepEqual(h.decisions, []);
});

test("interrupt: one window at a time; adoption only by a newer turn; clearForTurn frees the window", () => {
	const h = makeEngine();
	assert.equal(h.engine.begin(3, 42), true);
	assert.equal(h.engine.begin(8, 42), false, "a second begin while pending is ignored");
	assert.equal(h.engine.isAwaitingAdoption(4), true);
	assert.equal(h.engine.isAwaitingAdoption(3), false);
	assert.equal(h.engine.adoptTurn(3), false, "the old turn itself is not the barge turn");
	assert.equal(h.engine.adoptTurn(4), true);
	assert.equal(h.engine.adoptTurn(5), false, "only the first newer turn adopts");
	assert.equal(h.engine.isBargeTurn(4), true);
	assert.equal(h.engine.isBargeTurn(5), false);
	h.engine.notePartial("two words", SEC / 2);
	h.engine.clearForTurn(4);
	assert.equal(h.engine.phase, "idle");
	assert.equal(h.engine.begin(10, 42), true, "the next barge window can open");
});

test("interrupt words: ack phrases strip out of the real-word count", () => {
	assert.equal(isAckOnly("yeah"), true);
	assert.equal(isAckOnly("mm-hmm"), true);
	assert.equal(isAckOnly("got it"), true);
	assert.equal(isAckOnly("yeah, okay!"), true);
	assert.equal(isAckOnly("okay stop"), false);
	assert.equal(isAckOnly(""), false);
	assert.equal(realWordCount("okay stop talking"), 2);
	assert.equal(realWordCount("got it now"), 1);
	assert.equal(realWordCount("stop talking"), 2);
	assert.equal(realWordCount("yeah"), 0);
});

const TIMELINE = [
	{ text: "one two three four", startSample: 0, endSample: 1000 },
	{ text: "five six seven eight", startSample: 1000, endSample: 2000 },
];

test("interrupt heard-text: fully played phrases plus the cut phrase share at full, partial and zero playback", () => {
	assert.equal(heardText(TIMELINE, 2000), "one two three four five six seven eight", "full playback hears everything");
	assert.equal(heardText(TIMELINE, 3000), "one two three four five six seven eight", "past the end still hears everything");
	assert.equal(heardText(TIMELINE, 1500), "one two three four five six", "half of the cut phrase, floored to whole words");
	assert.equal(heardText(TIMELINE, 1250), "one two three four five", "a quarter of the cut phrase");
	assert.equal(heardText(TIMELINE, 1000), "one two three four", "exactly at the boundary only the finished phrase");
	assert.equal(heardText(TIMELINE, 0), "", "zero playback claims nothing heard");
	assert.equal(heardText(TIMELINE, undefined), "", "no count claims nothing heard");
	assert.equal(heardText(undefined, 1500), "", "no timeline claims nothing heard");
	assert.equal(heardNote(TIMELINE, 1500), `[You were cut off after: "one two three four five six"]`);
	assert.equal(heardNote(TIMELINE, 0), "");
});

test("interrupt: a settled pre-adoption window (timeout or resumed) never blocks later windows", () => {
	const h = makeEngine();
	h.engine.begin(3, 42);
	h.fireTimers(); // timeout cancel before any barge turn adopted
	assert.equal(h.engine.phase, "cancelled");
	assert.equal(h.engine.begin(9, 42), true, "the leftover settled window resets on the next begin");
	h.engine.adoptTurn(10);
	h.engine.notePartial("two real words", SEC / 2);
	assert.deepEqual(h.decisions.map((d) => d.decision), ["cancel", "confirm"]);

	const h2 = makeEngine();
	h2.engine.begin(3, 42);
	h2.engine.noteResumed(3); // settled before adoption
	h2.engine.discardPending();
	assert.equal(h2.engine.phase, "idle", "discardPending resets a settled window too");
	assert.equal(h2.engine.begin(9, 42), true);
});
