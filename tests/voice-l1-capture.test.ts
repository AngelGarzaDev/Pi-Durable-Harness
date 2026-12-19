// L1 hands-free streaming capture (PLAN Card L1): public/voice/capture.js state machine
// over a fake detector — pre-roll flush, silence end + resume on the same turn id,
// misfire discard, PTT detector-ignore + manual end, reply-playing gate, RMS fallback.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createCapture } from "../public/voice/capture.js";

type DetectorHandlers = {
	onFrame: (frame: Float32Array, probs?: { isSpeech?: boolean }) => void;
	onSpeechStart: () => void;
	onSpeechRealStart?: () => void;
	onSpeechEnd: () => void;
	onVADMisfire: () => void;
};

function setGlobal(name: string, value: unknown): void {
	Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
}

class FakeBtn {
	attrs = new Map<string, string>();
	listeners = new Map<string, Array<() => void>>();
	setAttribute(k: string, v: string): void { this.attrs.set(k, v); }
	addEventListener(t: string, f: () => void): void {
		const a = this.listeners.get(t) ?? [];
		a.push(f);
		this.listeners.set(t, a);
	}
	dispatch(t: string): void { for (const f of this.listeners.get(t) ?? []) f(); }
}

function feed(handlers: DetectorHandlers, value: number, count: number): void {
	for (let i = 0; i < count; i++) handlers.onFrame(new Float32Array(512).fill(value));
}

function firstSample(payload: Uint8Array): number {
	return new DataView(payload.buffer, payload.byteOffset, payload.byteLength).getInt16(0, true);
}

function pcm(v: number): number { return Math.round(v * 0x7fff); }

function makeCapture(opts: { ptt?: boolean; createDetector?: unknown; detectorHook?: (s: Record<string, unknown>) => void; detectorThrows?: boolean; onBargeInSpeech?: () => void } = {}) {
	const storage = new Map<string, string>();
	setGlobal("localStorage", {
		getItem: (k: string) => storage.get(k) ?? null,
		setItem: (k: string, v: string) => { storage.set(k, v); },
	});
	if (opts.ptt) storage.set("pdw.ptt", "1");
	if (typeof globalThis.WebSocket === "undefined") setGlobal("WebSocket", { OPEN: 1 });
	const blurHandlers: Array<() => void> = [];
	setGlobal("addEventListener", (t: string, f: () => void) => { if (t === "blur") blurHandlers.push(f); });

	const track = { stopped: false, stop(): void { this.stopped = true; } };
	const stream = { getTracks: () => [track] };
	setGlobal("navigator", { mediaDevices: { getUserMedia: async () => stream } });

	const appState: Record<string, unknown> = {
		convoGen: 1, convoOn: false, convoPhase: "off", micStop: null, convoStarting: false,
		sttPending: false, ws: { readyState: 1 }, pendingAutoText: "stale", replyEl: null,
		ttsPending: false, ttsLate: false, discardNextClip: false,
	};
	const convoBtn = { classList: { add: (_c: string) => {}, remove: (_c: string) => {} } };
	const pttBtn = new FakeBtn();
	const frames: Array<{ kind: number; turnId: number; payload: Uint8Array }> = [];
	const turnEnds: string[] = [];
	const beginTurns: number[] = [];
	const msgs: string[] = [];
	let turnStarts = 0;
	let turnSeq = 0;
	let detectorDestroyed = 0;
	let armGrace = 0;
	let handlers: DetectorHandlers | null = null;

	const capture = createCapture({
		appState, convoBtn, pttBtn, MIC_MAX_MS: 60000,
		sendVoiceStt: (_a: string, _m: string) => {},
		setVoiceMsg: (t: string) => { msgs.push(t); },
		exitConversation: () => {},
		refreshConvoBtn: () => {},
		clearConvoThinkingGrace: () => {},
		armConvoThinkingGrace: () => { armGrace++; },
		stopSpeech: () => {},
		retirePendingSpeech: () => {},
		onBargeInSpeech: opts.onBargeInSpeech,
		beginTurn: () => { const id = ++turnSeq; beginTurns.push(id); return id; },
		sendTurnStart: () => { turnStarts++; return true; },
		sendTurnEnd: (reason: string) => { turnEnds.push(reason); return true; },
		sendFrame: (kind: number, turnId: number, payload: Uint8Array) => {
			frames.push({ kind, turnId, payload: Uint8Array.from(payload) });
			return true;
		},
		createDetector: opts.createDetector ?? (async (h: DetectorHandlers) => {
			handlers = h;
			opts.detectorHook?.(appState);
			if (opts.detectorThrows) throw new Error("assets unavailable");
			return { destroy: () => { detectorDestroyed++; } };
		}),
	} as never);

	return {
		capture, appState, pttBtn, storage, track, frames, turnEnds, beginTurns, msgs,
		get handlers(): DetectorHandlers { return handlers!; },
		get turnStarts(): number { return turnStarts; },
		get detectorDestroyed(): number { return detectorDestroyed; },
		get armGrace(): number { return armGrace; },
		fireBlur(): void { for (const f of blurHandlers) f(); },
		stopMic(): void { (appState.micStop as (() => void) | null)?.(); },
	};
}

test("L1 hands-free: pre-roll flush, live frames, silence end, resume re-sends turn.start on same turn id, turn.closed -> thinking", async () => {
	const h = makeCapture();
	assert.equal(await h.capture.startListening(), true);
	assert.equal(h.appState.convoPhase, "listening");
	assert.equal(h.appState.pendingAutoText, null);
	const hd = h.handlers;
	// 12 pre-speech frames; the ring keeps only the last 10 (320 ms).
	for (let i = 0; i < 12; i++) hd.onFrame(new Float32Array(512).fill((i + 1) / 100));
	hd.onSpeechStart();
	assert.deepEqual(h.beginTurns, [1]);
	assert.equal(h.appState.convoPhase, "hearing");
	assert.equal(h.frames.length, 16, "10 pre-roll frames re-chunked to 20 ms frames");
	assert.ok(h.frames.every((f) => f.kind === 1 && f.turnId === 1 && f.payload.length === 640));
	assert.ok(Math.abs(firstSample(h.frames[0].payload) - pcm(0.03)) <= 1, "pre-roll starts at the oldest kept frame");
	assert.ok(Math.abs(firstSample(h.frames[15].payload) - pcm(0.12)) <= 1, "pre-roll ends at the newest kept frame");
	feed(hd, 0.5, 1); // live frame while hearing: 512 samples -> one 320-sample frame out
	assert.equal(h.frames.length, 17);
	hd.onSpeechEnd();
	assert.deepEqual(h.turnEnds, ["silence"]);
	assert.equal(h.appState.convoPhase, "waiting");
	feed(hd, 0.2, 3); // waiting: ring fills, nothing sent
	assert.equal(h.frames.length, 17);
	hd.onSpeechStart(); // resume: same turn, turn.start re-sent, only unsent frames flushed
	assert.deepEqual(h.beginTurns, [1], "no new turn begun on resume");
	assert.equal(h.turnStarts, 1);
	assert.equal(h.appState.convoPhase, "hearing");
	assert.equal(h.frames.length, 21, "3 waiting frames (1536 samples) flush as 4 frames, no duplicates of live-sent audio");
	for (const f of h.frames.slice(17)) assert.ok(Math.abs(firstSample(f.payload) - pcm(0.2)) <= 1);
	h.capture.handleTurnClosed({ type: "turn.closed", turnId: 99, chatId: 7 });
	assert.equal(h.appState.convoPhase, "hearing", "a turn.closed for another turn is ignored");
	hd.onSpeechEnd();
	assert.deepEqual(h.turnEnds, ["silence", "silence"]);
	h.capture.handleTurnClosed({ type: "turn.closed", turnId: 1, chatId: 7 });
	assert.equal(h.appState.convoPhase, "thinking");
	assert.equal(h.armGrace, 1, "thinking arms the strand-recovery grace");
	h.appState.discardNextClip = true; // as exitConversation sets for any micStop
	h.stopMic();
	assert.equal(h.appState.discardNextClip, false, "streaming teardown clears the clip discard flag");
	assert.equal(h.detectorDestroyed, 1);
	assert.equal(h.track.stopped, true);
});

test("L1 misfire: turn.end silence + listening, its turn.closed never forces thinking, misfire audio not re-flushed", async () => {
	const h = makeCapture();
	assert.equal(await h.capture.startListening(), true);
	const hd = h.handlers;
	feed(hd, 0.1, 10);
	hd.onSpeechStart();
	assert.deepEqual(h.beginTurns, [1]);
	assert.equal(h.frames.length, 16);
	hd.onVADMisfire();
	assert.deepEqual(h.turnEnds, ["silence"]);
	assert.equal(h.appState.convoPhase, "listening");
	feed(hd, 0.3, 10);
	hd.onSpeechStart();
	assert.deepEqual(h.beginTurns, [1, 2]);
	assert.equal(h.frames.length, 32);
	hd.onVADMisfire(); // second misfire BEFORE either close arrives (a single-slot discard would lose turn 1)
	assert.deepEqual(h.turnEnds, ["silence", "silence"]);
	h.capture.handleTurnClosed({ type: "turn.closed", turnId: 1, chatId: 7 });
	assert.equal(h.appState.convoPhase, "listening", "first misfire close stays listening");
	h.capture.handleTurnClosed({ type: "turn.closed", turnId: 2, chatId: 7 });
	assert.equal(h.appState.convoPhase, "listening", "second misfire close stays listening");
	assert.equal(h.armGrace, 0, "misfire closes never arm thinking recovery");
	for (const f of h.frames.slice(16)) assert.ok(Math.abs(firstSample(f.payload) - pcm(0.3)) <= 1, "only the new pre-roll is flushed");
	h.stopMic();
});

test("L1 gate: detector speech start while a reply is playing never begins a turn", async () => {
	const h = makeCapture();
	assert.equal(await h.capture.startListening(), true);
	const hd = h.handlers;
	feed(hd, 0.4, 10);
	h.appState.replyEl = { paused: false };
	hd.onSpeechStart();
	assert.deepEqual(h.beginTurns, []);
	assert.equal(h.appState.convoPhase, "listening");
	hd.onFrame(new Float32Array(512).fill(0.4), { isSpeech: true });
	assert.deepEqual(h.beginTurns, [], "an isSpeech frame is still gated while the reply plays");
	(h.appState.replyEl as { paused: boolean }).paused = true;
	// No second SpeechStart event arrives for that segment (the detector fires once per segment);
	// the next isSpeech frame after the gate lifts re-triggers the start path instead.
	hd.onFrame(new Float32Array(512).fill(0.4), { isSpeech: true });
	assert.deepEqual(h.beginTurns, [1]);
	h.stopMic();
});

test("L1 push-to-talk: detector ignored in PTT mode, hold begins turn, detector end ignored while held, release ends manual, toggle persists pdw.ptt", async () => {
	const h = makeCapture({ ptt: true });
	assert.equal(h.pttBtn.attrs.get("aria-pressed"), "true");
	assert.equal(await h.capture.startListening(), true);
	const hd = h.handlers;
	feed(hd, 0.4, 10);
	hd.onSpeechStart();
	assert.deepEqual(h.beginTurns, [], "detector ignored while PTT mode is on (not held)");
	assert.equal(h.capture.pttPress(), true);
	assert.deepEqual(h.beginTurns, [1]);
	assert.equal(h.appState.convoPhase, "hearing");
	assert.equal(h.frames.length, 16, "pre-roll flushed on press");
	hd.onSpeechEnd(); // detector end while held: ignored
	assert.deepEqual(h.turnEnds, []);
	feed(hd, 0.7, 2); // held frames flow
	assert.ok(h.frames.length > 16);
	h.fireBlur(); // a lost keyup (alt-tab) releases the hold instead of sticking it forever
	assert.deepEqual(h.turnEnds, ["manual"]);
	assert.equal(h.appState.convoPhase, "listening");
	assert.equal(h.capture.pttRelease(), false, "blur already released the hold");
	h.pttBtn.dispatch("pointerdown"); // button hold begins turn 2
	assert.deepEqual(h.beginTurns, [1, 2]);
	h.pttBtn.dispatch("pointerup");
	assert.deepEqual(h.turnEnds, ["manual", "manual"]);
	h.pttBtn.dispatch("click"); // consumed by the hold that just ended
	assert.equal(h.storage.get("pdw.ptt"), "1", "the hold-ending click does not toggle the mode");
	await new Promise((r) => setTimeout(r, 10)); // click-suppress flag resets after the gesture
	h.pttBtn.dispatch("click"); // genuine toggle click: mode off, persisted
	assert.equal(h.storage.get("pdw.ptt"), "0");
	assert.equal(h.pttBtn.attrs.get("aria-pressed"), "false");
	hd.onSpeechStart(); // hands-free again
	assert.deepEqual(h.beginTurns, [1, 2, 3]);
	h.stopMic();
});

test("L1 assets fail: detector creation failure falls back to the RMS clip path", async () => {
	const h = makeCapture({ createDetector: async () => { throw new Error("assets unavailable"); } });
	class FakeRecorder {
		static instances: FakeRecorder[] = [];
		static isTypeSupported(_m: string): boolean { return true; }
		state = "inactive";
		mimeType: string;
		onstop: (() => void) | null = null;
		constructor(_stream: unknown, opts?: { mimeType?: string }) {
			this.mimeType = opts?.mimeType ?? "audio/webm";
			FakeRecorder.instances.push(this);
		}
		start(): void { this.state = "recording"; }
		stop(): void { if (this.state !== "inactive") { this.state = "inactive"; this.onstop?.(); } }
	}
	setGlobal("MediaRecorder", FakeRecorder);
	try {
		assert.equal(await h.capture.startListening(), true);
		assert.equal(FakeRecorder.instances.length, 1, "clip recorder constructed on fallback");
		assert.equal(FakeRecorder.instances[0].state, "recording");
		assert.equal(h.appState.convoPhase, "listening");
		h.appState.discardNextClip = true; // consume the pending onstop quietly, no restart loop
		h.stopMic();
		assert.equal(FakeRecorder.instances[0].state, "inactive");
	} finally {
		delete (globalThis as Record<string, unknown>).MediaRecorder;
	}
});

test("L1 exit during detector load: rejection after exit does not resurrect via clip fallback", async () => {
	const h = makeCapture({
		detectorThrows: true,
		detectorHook: (s) => { s.convoGen = 99; s.convoOn = false; }, // exitConversation during MicVAD.new
	});
	class FakeRecorder {
		static instances: FakeRecorder[] = [];
		static isTypeSupported(_m: string): boolean { return true; }
		state = "inactive";
		start(): void { this.state = "recording"; }
		stop(): void { this.state = "inactive"; }
		constructor() { FakeRecorder.instances.push(this); }
	}
	setGlobal("MediaRecorder", FakeRecorder);
	try {
		assert.equal(await h.capture.startListening(), false);
		assert.equal(FakeRecorder.instances.length, 0, "clip fallback must not open the mic after exit");
		assert.equal(h.appState.convoOn, false);
		assert.equal(h.appState.convoPhase, "off");
	} finally {
		delete (globalThis as Record<string, unknown>).MediaRecorder;
	}
});

test("L1 B1: speech start while speaking with reply playing routes to onBargeInSpeech (no turn begun)", async () => {
	let barges = 0;
	const h = makeCapture({ onBargeInSpeech: () => { barges++; } });
	assert.equal(await h.capture.startListening(), true);
	h.appState.convoPhase = "speaking";
	h.appState.replyEl = { paused: false };
	h.handlers.onSpeechStart();
	assert.equal(barges, 0, "provisional start must not pre-empt playback (review F3)");
	h.handlers.onSpeechRealStart?.();
	assert.equal(barges, 1);
	h.handlers.onSpeechStart();
	assert.equal(barges, 1, "provisional starts never route while speaking");
	assert.deepEqual(h.beginTurns, []);
	assert.equal(h.appState.convoPhase, "speaking");
});

test("L1 B1: startBargeTurn begins a turn and flushes pre-roll while speaking", async () => {
	const h = makeCapture();
	assert.equal(await h.capture.startListening(), true);
	h.appState.convoPhase = "speaking";
	feed(h.handlers, 0.2, 3);
	assert.equal(h.capture.startBargeTurn(), true);
	assert.deepEqual(h.beginTurns, [1]);
	assert.equal(h.appState.convoPhase, "hearing");
	assert.ok(h.frames.length > 0);
	assert.ok(h.frames.every((f) => f.kind === 1 && f.turnId === 1));
	assert.equal(h.capture.startBargeTurn(), false, "second call is a no-op outside speaking phases");
});

test("L1 B1: discardBargeTurn returns to speaking and ignores the late turn.closed", async () => {
	const h = makeCapture();
	assert.equal(await h.capture.startListening(), true);
	h.appState.convoPhase = "speaking";
	assert.equal(h.capture.startBargeTurn(), true);
	assert.equal(h.capture.discardBargeTurn(), true);
	assert.equal(h.appState.convoPhase, "speaking");
	h.capture.handleTurnClosed({ type: "turn.closed", turnId: 1, chatId: 7 });
	assert.equal(h.appState.convoPhase, "speaking", "discarded barge turn must not arm thinking");
	assert.equal(h.capture.discardBargeTurn(), false);
});

test("L1 B1 review F1: discardBargeTurn works after the utterance ended (waiting)", async () => {
	const h = makeCapture();
	assert.equal(await h.capture.startListening(), true);
	h.appState.convoPhase = "speaking";
	assert.equal(h.capture.startBargeTurn(), true);
	assert.equal(h.appState.convoPhase, "hearing");
	h.handlers.onSpeechEnd();
	assert.equal(h.appState.convoPhase, "waiting", "silence ends the utterance but retains the turn id");
	assert.equal(h.capture.discardBargeTurn(), true);
	assert.equal(h.appState.convoPhase, "speaking");
	h.capture.handleTurnClosed({ type: "turn.closed", turnId: 1, chatId: 7 });
	assert.equal(h.appState.convoPhase, "speaking", "discarded turn.closed must not force thinking");
});

test("L1 B1 review F4: pttPress is a no-op while muted", async () => {
	const h = makeCapture({ ptt: true });
	assert.equal(await h.capture.startListening(), true);
	h.capture.setMuted(true);
	assert.equal(h.capture.pttPress(), false);
	assert.deepEqual(h.beginTurns, []);
});

test("L1 B1: muted capture drops frames and speech starts until unmuted", async () => {
	const h = makeCapture();
	assert.equal(await h.capture.startListening(), true);
	h.capture.setMuted(true);
	h.handlers.onSpeechStart();
	assert.deepEqual(h.beginTurns, []);
	assert.equal(h.appState.convoPhase, "listening");
	feed(h.handlers, 0.2, 3);
	assert.equal(h.frames.length, 0);
	h.capture.setMuted(false);
	h.handlers.onSpeechStart();
	assert.deepEqual(h.beginTurns, [1]);
	assert.equal(h.appState.convoPhase, "hearing");
});

