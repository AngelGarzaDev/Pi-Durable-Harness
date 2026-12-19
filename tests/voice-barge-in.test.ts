// B1 barge-in state machine (PLAN Card B1): public/voice/barge-in.js over fake
// player/socket/capture deps and manual timers — pause, confirm, cancel, 2s
// timeout, stale-turn guards, mute hold, reset.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createBargeIn } from "../public/voice/barge-in.js";

function makeBarge(opts: { pauseResult?: unknown } = {}) {
	const calls: string[] = [];
	type TimerRec = { fn: () => void; ms: number; cleared: boolean };
	const timers = new Map<number, TimerRec>();
	let nextId = 1;
	let pauseResult: unknown = opts.pauseResult === undefined ? { played: 4800, turnId: 11 } : opts.pauseResult;
	const appState = { convoOn: true, convoPhase: "speaking" };
	const deps = {
		appState,
		pausePlayback: () => { calls.push("pause"); return pauseResult; },
		resumePlayback: () => { calls.push("resume"); return true; },
		clearPlayback: () => { calls.push("clear"); },
		sendPlaybackPaused: (t: number, played?: number) => { calls.push(`paused:${t}:${played}`); return true; },
		sendPlaybackResumed: (t: number) => { calls.push(`resumed:${t}`); return true; },
		beginBargeTurn: () => { calls.push("begin"); return true; },
		discardBargeTurn: () => { calls.push("discard"); return true; },
		setMutedCapture: (m: boolean) => { calls.push(`muted:${m}`); },
		refreshConvoBtn: () => { calls.push("refresh"); },
		setVoiceMsg: (t: string) => { calls.push(`msg:${t}`); },
		setTimeoutFn: (fn: () => void, ms: number) => { const id = nextId++; timers.set(id, { fn, ms, cleared: false }); return id; },
		clearTimeoutFn: (id: number) => { const r = timers.get(id); if (r) r.cleared = true; },
	} as never;
	const barge = createBargeIn(deps);
	return {
		barge, appState, calls, timers,
		fireTimers(): void { for (const r of [...timers.values()]) { if (!r.cleared) { r.cleared = true; r.fn(); } } },
		armedMs(): number[] { return [...timers.values()].filter((r) => !r.cleared).map((r) => r.ms); },
		setPause(v: unknown): void { pauseResult = v; },
		count(name: string): number { return calls.filter((c) => c === name).length; },
	};
}

test("barge-in: speech start pauses at once, sends playback.paused (old turn), begins new turn, arms 2s", () => {
	const h = makeBarge();
	assert.equal(h.barge.handleSpeechStart(), true);
	assert.deepEqual(h.calls.slice(0, 3), ["pause", "paused:11:4800", "begin"]);
	assert.deepEqual(h.armedMs(), [2000]);
	assert.deepEqual(h.barge.getState().mode, "paused");
	assert.equal(h.barge.getState().pausedTurnId, 11);
	assert.equal(h.barge.getState().playedCount, 4800);
});

test("barge-in: interrupt.confirm clears playback and disarms; the barge turn keeps streaming", () => {
	const h = makeBarge();
	h.barge.handleSpeechStart();
	assert.equal(h.barge.handleInterrupt({ type: "interrupt.confirm", turnId: 11 } as never), true);
	assert.equal(h.count("clear"), 1);
	assert.equal(h.count("resume"), 0);
	assert.equal(h.count("discard"), 0);
	assert.equal(h.barge.getState().mode, "idle");
	const before = h.calls.length;
	h.fireTimers();
	assert.equal(h.calls.length, before, "timeout disarmed after confirm");
});

test("barge-in: interrupt.cancel resumes, sends playback.resumed and discards the tentative turn", () => {
	const h = makeBarge();
	h.barge.handleSpeechStart();
	assert.equal(h.barge.handleInterrupt({ type: "interrupt.cancel", turnId: 11 } as never), true);
	const tail = h.calls.slice(3);
	assert.ok(tail.indexOf("resume") >= 0 && tail.indexOf("resume") < tail.indexOf("resumed:11"));
	assert.ok(tail.indexOf("resumed:11") < tail.indexOf("discard"));
	assert.equal(h.barge.getState().mode, "idle");
});

test("barge-in: 2s timeout without a decision resumes like cancel", () => {
	const h = makeBarge();
	h.barge.handleSpeechStart();
	h.fireTimers();
	assert.equal(h.count("resume"), 1);
	assert.equal(h.count("resumed:11"), 1);
	assert.equal(h.count("discard"), 1);
	assert.equal(h.barge.getState().mode, "idle");
});

test("barge-in: stale-turn decision ignored; second speech start while paused deduped", () => {
	const h = makeBarge();
	h.barge.handleSpeechStart();
	assert.equal(h.barge.handleInterrupt({ type: "interrupt.confirm", turnId: 99 } as never), false);
	assert.equal(h.barge.getState().mode, "paused");
	assert.equal(h.barge.handleSpeechStart(), false);
	assert.equal(h.count("pause"), 1);
});

test("barge-in: nothing playing -> speech start is a no-op; conversation off -> no-op", () => {
	const h = makeBarge({ pauseResult: null });
	assert.equal(h.barge.handleSpeechStart(), false);
	assert.deepEqual(h.calls, ["pause"]);
	assert.equal(h.timers.size, 0);
	const h2 = makeBarge();
	h2.appState.convoOn = false;
	assert.equal(h2.barge.handleSpeechStart(), false);
	assert.deepEqual(h2.calls, []);
});

test("barge-in: speakText sequence (no streamed turnId) pauses locally without protocol sends", () => {
	const h = makeBarge({ pauseResult: { played: 2400, turnId: null } });
	assert.equal(h.barge.handleSpeechStart(), true);
	assert.equal(h.calls.filter((c) => c.startsWith("paused:")).length, 0);
	assert.equal(h.count("begin"), 1);
	assert.equal(h.barge.handleInterrupt({ type: "interrupt.confirm", turnId: 5 } as never), false, "numeric decisions pertain to streamed turns, not a seq pause (review F6)");
	assert.equal(h.count("clear"), 0);
	assert.equal(h.barge.handleInterrupt({ type: "interrupt.confirm" } as never), true, "a turn-less local decision still settles a seq pause");
	assert.equal(h.count("clear"), 1);
});

test("barge-in mute: holds playback locally, blocks speech-start, unmute resumes the hold", () => {
	const h = makeBarge();
	h.barge.setMuted(true);
	assert.deepEqual(h.calls.slice(0, 2), ["muted:true", "pause"]);
	assert.equal(h.barge.getState().muteHold, true);
	assert.equal(h.barge.handleSpeechStart(), false);
	assert.equal(h.count("paused:11"), 0, "mute hold sends no protocol messages");
	h.barge.setMuted(false);
	assert.equal(h.count("resume"), 1);
	assert.equal(h.barge.getState().muteHold, false);
});

test("barge-in mute during a pending decision: unmute must not resume over it", () => {
	const h = makeBarge();
	h.barge.handleSpeechStart();
	h.barge.setMuted(true);
	assert.equal(h.count("pause"), 1, "no second pause while decision pending");
	h.barge.setMuted(false);
	assert.equal(h.count("resume"), 0);
	assert.equal(h.barge.handleInterrupt({ type: "interrupt.cancel", turnId: 11 } as never), true);
	assert.equal(h.count("resume"), 1);
});

test("barge-in reset: disarms timer and returns to idle without resuming", () => {
	const h = makeBarge();
	h.barge.handleSpeechStart();
	h.barge.reset();
	assert.equal(h.barge.getState().mode, "idle");
	const before = h.calls.length;
	h.fireTimers();
	assert.equal(h.calls.length, before);
	assert.equal(h.barge.handleSpeechStart(), true, "a later barge-in works after reset");
	assert.equal(h.count("pause"), 2);
});

test("barge-in review F2: mute during a pending decision holds the decision-resume until unmute", () => {
	const h = makeBarge();
	h.barge.handleSpeechStart();
	h.barge.setMuted(true);
	h.fireTimers(); // 2s timeout -> resumeAfterDecision while muted
	assert.equal(h.count("resume"), 0, "muted decision-resume must not play aloud");
	assert.equal(h.count("resumed:11"), 0, "nothing resumed: no playback.resumed send");
	assert.equal(h.count("discard"), 1, "the tentative barge turn is still discarded");
	assert.equal(h.barge.getState().muteHold, true);
	assert.equal(h.barge.getState().mode, "idle");
	h.barge.setMuted(false);
	assert.equal(h.count("resume"), 1, "unmute resumes the held playback");
	assert.equal(h.barge.getState().muteHold, false);
});

test("barge-in review F4: reset unmutes capture so mute cannot leak into the next conversation", () => {
	const h = makeBarge();
	h.barge.setMuted(true);
	h.calls.length = 0;
	h.barge.reset();
	assert.equal(h.barge.getState().muted, false);
	assert.deepEqual(h.calls, ["muted:false"]);
});

test("barge-in review F4: #mute is hidden outside voice mode like #ptt", () => {
	const css = readFileSync("public/app.css", "utf8");
	assert.match(css, /html:not\(\.voice-on\) #mute \{ display: none; \}/);
});
