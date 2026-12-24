// L1 hands-free streaming capture (PLAN Card L1): public/voice/capture.js state machine
// over a fake detector — pre-roll flush, silence end + resume on the same turn id,
// misfire discard, reply-playing gate, RMS fallback. (MUTE-PTT-REMOVE deleted the
// push-to-talk mode and mute gate; hands-free detection is the only talk mode.)
import { test } from "node:test";
import assert from "node:assert/strict";
import { createCapture } from "../public/voice/capture.js";
import { createDebugCapture } from "../public/voice/debug-capture.js";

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

function feed(handlers: DetectorHandlers, value: number, count: number): void {
	for (let i = 0; i < count; i++) handlers.onFrame(new Float32Array(512).fill(value));
}

function firstSample(payload: Uint8Array): number {
	return new DataView(payload.buffer, payload.byteOffset, payload.byteLength).getInt16(0, true);
}

function pcm(v: number): number { return Math.round(v * 0x7fff); }

function makeCapture(opts: { createDetector?: unknown; detectorHook?: (s: Record<string, unknown>) => void; detectorThrows?: boolean; onBargeInSpeech?: () => void; debug?: unknown } = {}) {
	if (typeof globalThis.WebSocket === "undefined") setGlobal("WebSocket", { OPEN: 1 });

	const track = { stopped: false, stop(): void { this.stopped = true; } };
	const stream = { getTracks: () => [track] };
	setGlobal("navigator", { mediaDevices: { getUserMedia: async () => stream } });

	const appState: Record<string, unknown> = {
		convoGen: 1, convoOn: false, convoPhase: "off", micStop: null, convoStarting: false,
		sttPending: false, ws: { readyState: 1 }, pendingAutoText: "stale", replyEl: null,
		ttsPending: false, ttsLate: false, discardNextClip: false, follow: false,
	};
	const convoBtn = { classList: { add: (_c: string) => {}, remove: (_c: string) => {} } };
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
		appState, convoBtn, MIC_MAX_MS: 60000,
		sendVoiceStt: (_a: string, _m: string) => {},
		setVoiceMsg: (t: string) => { msgs.push(t); },
		exitConversation: () => {},
		refreshConvoBtn: () => {},
		clearConvoThinkingGrace: () => {},
		armConvoThinkingGrace: () => { armGrace++; },
		stopSpeech: () => {},
		retirePendingSpeech: () => {},
		onBargeInSpeech: opts.onBargeInSpeech,
		debug: opts.debug,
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
		capture, appState, track, frames, turnEnds, beginTurns, msgs,
		get handlers(): DetectorHandlers { return handlers!; },
		get turnStarts(): number { return turnStarts; },
		get detectorDestroyed(): number { return detectorDestroyed; },
		get armGrace(): number { return armGrace; },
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
	assert.equal(h.appState.follow, false, "an ignored turn.closed does not force follow (VF2)");
	hd.onSpeechEnd();
	assert.deepEqual(h.turnEnds, ["silence", "silence"]);
	h.capture.handleTurnClosed({ type: "turn.closed", turnId: 1, chatId: 7 });
	assert.equal(h.appState.convoPhase, "thinking");
	assert.equal(h.appState.follow, true, "a completed spoken turn re-sticks to the newest reply (VF2)");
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
	assert.equal(h.appState.follow, false, "discarded misfire closes never force follow (VF2)");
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

test("VF3 debug capture: retained mic PCM includes pre-roll and live frames, finalised on turn.closed", async () => {
	const dbg = createDebugCapture({ now: () => 1000 });
	dbg.setEnabled(true);
	const h = makeCapture({ debug: dbg });
	assert.equal(await h.capture.startListening(), true);
	const hd = h.handlers;
	feed(hd, 0.1, 10);
	hd.onSpeechStart();
	feed(hd, 0.5, 1);
	hd.onSpeechEnd();
	feed(hd, 0.2, 3);
	hd.onSpeechStart();
	hd.onSpeechEnd();
	h.capture.handleTurnClosed({ type: "turn.closed", turnId: 1, chatId: 7 });
	assert.equal(h.appState.convoPhase, "thinking");
	const bundle = await dbg.buildBundle();
	const bytes = new Uint8Array(await bundle.blob.arrayBuffer());
	const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const nameLen = dv.getUint16(26, true);
	const extraLen = dv.getUint16(28, true);
	const size = dv.getUint32(18, true);
	const doc = JSON.parse(new TextDecoder().decode(bytes.subarray(30 + nameLen + extraLen, 30 + nameLen + extraLen + size)));
	assert.equal(doc.turns.length, 1);
	assert.equal(doc.turns[0].file, "mic-1.wav");
	assert.equal(doc.turns[0].outcome, "closed");
	assert.equal(doc.turns[0].samples, 7168, "10 pre-roll + 1 live + 3 waiting frames, 512 samples each");
	h.stopMic();
});
