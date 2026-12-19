// Browser voice socket (PLAN V0-2): public/voice/socket.js over a fake WebSocket.
// Pins the wire behaviour the server session relies on: turn numbering, ids on
// every send, timing marks going up, and stale/other-chat replies dropped.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
	buildVoiceBinaryFrame,
	createVoiceSocket,
	parseVoiceBinaryFrame,
} from "../public/voice/socket.js";

class FakeWs {
	static OPEN = 1;
	readyState = 1;
	sent: Record<string, unknown>[] = [];
	rawSent: unknown[] = [];
	onopen: (() => void) | null = null;
	onmessage: ((e: { data: unknown }) => void) | null = null;
	onclose: (() => void) | null = null;
	onerror: (() => void) | null = null;
	constructor(public url: string) {}
	send(data: unknown): void {
		if (typeof data === "string") this.sent.push(JSON.parse(data) as Record<string, unknown>);
		else this.rawSent.push(data);
	}
	close(): void {
		this.readyState = 3;
		this.onclose?.();
	}
}

function makeSock(chatId: unknown = 7) {
	let ws: FakeWs | null = null;
	let reqN = 0;
	const texts: Record<string, unknown>[] = [];
	const audios: Record<string, unknown>[] = [];
	const errors: Record<string, unknown>[] = [];
	const turnClosed: Record<string, unknown>[] = [];
	const interrupts: Record<string, unknown>[] = [];
	let chat: unknown = chatId;
	const sock = createVoiceSocket({
		getChatId: () => chat,
		onText: (m: Record<string, unknown>) => texts.push(m),
		onAudio: (m: Record<string, unknown>) => audios.push(m),
		onError: (m: Record<string, unknown>) => errors.push(m),
		onTurnClosed: (m: Record<string, unknown>) => turnClosed.push(m),
		onInterrupt: (m: Record<string, unknown>) => interrupts.push(m),
		url: "ws://127.0.0.1:18788/ws/voice",
		makeWebSocket: (u: string) => {
			ws = new FakeWs(u);
			return ws;
		},
		makeRequestId: () => `r${++reqN}`,
		now: () => 5000,
	});
	return {
		sock,
		get ws(): FakeWs {
			return ws!;
		},
		setChat: (v: unknown) => {
			chat = v;
		},
		texts,
		audios,
		errors,
		turnClosed,
		interrupts,
	};
}

test("voice-client-socket sendStt: turn.start + voice.stt + speechEnd timing, ids from getChatId", () => {
	const h = makeSock(7);
	const ok = h.sock.sendStt("QUJD", "audio/wav");
	assert.equal(ok, true);
	assert.equal(h.sock.currentTurnId(), 1);
	assert.deepEqual(h.ws.sent, [
		{ type: "turn.start", turnId: 1, chatId: 7 },
		{ type: "voice.stt", turnId: 1, chatId: 7, requestId: "r1", audio: "QUJD", mime: "audio/wav" },
		{ type: "timing", turnId: 1, chatId: 7, marks: { speechEnd: 5000 } },
	]);
});

test("voice-client-socket sendTts: reuses the current turn (no second turn.start)", () => {
	const h = makeSock(7);
	h.sock.sendStt("QUJD", "audio/wav");
	const ok = h.sock.sendTts("Hello.");
	assert.equal(ok, true);
	assert.equal(h.ws.sent.length, 4);
	assert.deepEqual(h.ws.sent[3], {
		type: "voice.tts",
		turnId: 1,
		chatId: 7,
		requestId: "r2",
		text: "Hello.",
	});
	assert.equal(h.sock.currentTurnId(), 1);
});

test("voice-client-socket: a fresh sendTts with no turn begins turn 1", () => {
	const h = makeSock(null);
	h.sock.sendTts("hi");
	assert.equal(h.sock.currentTurnId(), 1);
	assert.deepEqual(h.ws.sent[0], { type: "turn.start", turnId: 1, chatId: null });
	assert.equal(h.ws.sent[1].type, "voice.tts");
	assert.equal(h.ws.sent[1].chatId, null);
});

test("voice-client-socket: incoming voice-text for the current turn/chat reaches onText", () => {
	const h = makeSock(7);
	h.sock.sendStt("QUJD", "audio/wav");
	const handled = h.sock.handleMessageData(
		JSON.stringify({ type: "voice-text", turnId: 1, chatId: 7, text: "hello" }),
		false,
	);
	assert.equal(handled, true);
	assert.equal(h.texts.length, 1);
	assert.equal(h.texts[0].text, "hello");
	// transcriptReady timing goes back up on the same socket.
	const timing = h.ws.sent[h.ws.sent.length - 1];
	assert.deepEqual(timing, { type: "timing", turnId: 1, chatId: 7, marks: { transcriptReady: 5000 } });
});

test("voice-client-socket: stale-turn and other-chat voice-text are dropped", () => {
	const h = makeSock(7);
	h.sock.sendStt("QUJD", "audio/wav");
	h.sock.handleMessageData(JSON.stringify({ type: "voice-text", turnId: 1, chatId: 7, text: "first" }), false);
	const stale = h.sock.handleMessageData(
		JSON.stringify({ type: "voice-text", turnId: 0, chatId: 7, text: "old" }),
		false,
	);
	const otherChat = h.sock.handleMessageData(
		JSON.stringify({ type: "voice-text", turnId: 1, chatId: 999, text: "wrong chat" }),
		false,
	);
	assert.equal(stale, false);
	assert.equal(otherChat, false);
	assert.equal(h.texts.length, 1);
});

test("voice-client-socket: result errors reach onError only for the current turn/chat", () => {
	const h = makeSock(7);
	h.sock.sendTts("hi");
	assert.equal(
		h.sock.handleMessageData(
			JSON.stringify({ type: "result", ok: false, error: "boom", turnId: 1, chatId: 7 }),
			false,
		),
		true,
	);
	assert.equal(h.errors.length, 1);
	assert.equal(h.errors[0].error, "boom");
	const dropped = h.sock.handleMessageData(
		JSON.stringify({ type: "result", ok: false, error: "stale", turnId: 0, chatId: 7 }),
		false,
	);
	assert.equal(dropped, false);
	assert.equal(h.errors.length, 1);
});

test("voice-client-socket binary: build/parse roundtrip; stale frames dropped, fresh kind-2 returned", () => {
	const frame = buildVoiceBinaryFrame(2, 300, new Uint8Array([9, 8]));
	const parsed = parseVoiceBinaryFrame(frame);
	assert.equal(parsed?.kind, 2);
	assert.equal(parsed?.turnId, 300);
	assert.deepEqual(Array.from(parsed!.payload), [9, 8]);

	const h = makeSock(7);
	h.sock.sendStt("QUJD", "audio/wav"); // turn 1
	const fresh = h.sock.handleMessageData(buildVoiceBinaryFrame(2, 5, new Uint8Array([1])), true);
	assert.equal((fresh as { kind: number }).kind, 2);
	const stale = h.sock.handleMessageData(buildVoiceBinaryFrame(2, 4, new Uint8Array([1])), true);
	assert.equal(stale, null);
});

test("voice-client-socket: sends while CONNECTING are queued and flushed in order on open", () => {
	const h = makeSock(7);
	h.sock.connect();
	h.ws.readyState = 0; // CONNECTING
	const ok = h.sock.sendStt("QUJD", "audio/wav");
	assert.equal(ok, true, "a CONNECTING send is queued, not dropped");
	assert.equal(h.ws.sent.length, 0);
	h.ws.readyState = 1;
	h.ws.onopen?.();
	assert.deepEqual(h.ws.sent, [
		{ type: "turn.start", turnId: 1, chatId: 7 },
		{ type: "voice.stt", turnId: 1, chatId: 7, requestId: "r1", audio: "QUJD", mime: "audio/wav" },
		{ type: "timing", turnId: 1, chatId: 7, marks: { speechEnd: 5000 } },
	]);
});

test("voice-client-socket: a late onclose from a replaced socket does not clobber the live one", () => {
	const h = makeSock(7);
	h.sock.connect();
	const first = h.ws;
	h.sock.close();
	h.sock.ensure();
	const second = h.ws;
	assert.notEqual(second, first);
	first.onclose?.(); // late close event from the replaced socket
	assert.equal(h.ws, second);
	assert.equal(h.sock.sendStt("QUJD", "audio/wav"), true);
	assert.equal(second.sent.some((m) => m.type === "voice.stt"), true);
});

test("voice-client-socket: a future-turn other-chat message does not poison latestTurn", () => {
	const h = makeSock(7);
	h.sock.sendStt("QUJD", "audio/wav"); // turn 1
	const poison = h.sock.handleMessageData(
		JSON.stringify({ type: "voice-text", turnId: 9, chatId: 999, text: "wrong chat" }),
		false,
	);
	assert.equal(poison, false);
	const legit = h.sock.handleMessageData(
		JSON.stringify({ type: "voice-text", turnId: 1, chatId: 7, text: "hello" }),
		false,
	);
	assert.equal(legit, true);
	assert.equal(h.texts.length, 1);
});

test("voice-client-socket: result for another chat is dropped; stale voice-audio is dropped", () => {
	const h = makeSock(7);
	h.sock.sendTts("hi"); // turn 1
	const wrongChat = h.sock.handleMessageData(
		JSON.stringify({ type: "result", ok: false, error: "boom", turnId: 1, chatId: 999 }),
		false,
	);
	assert.equal(wrongChat, false);
	assert.equal(h.errors.length, 0);
	const staleAudio = h.sock.handleMessageData(
		JSON.stringify({ type: "voice-audio", turnId: 0, chatId: 7, audio: "QUJD", mime: "audio/wav" }),
		false,
	);
	assert.equal(staleAudio, false);
	assert.equal(h.audios.length, 0);
});

test("voice-client-socket: markTiming can stamp an explicit turn; sendControl needs a turn", () => {
	const h = makeSock(7);
	assert.equal(h.sock.sendControl("turn.end", { reason: "manual" }), false, "no turn yet");
	h.sock.sendStt("QUJD", "audio/wav"); // turn 1
	assert.equal(h.sock.markTiming("runStarted", 1234, 1), true);
	assert.deepEqual(h.ws.sent[h.ws.sent.length - 1], {
		type: "timing",
		turnId: 1,
		chatId: 7,
		marks: { runStarted: 1234 },
	});
	assert.equal(h.sock.sendControl("turn.end", { reason: "manual" }), true);
	assert.deepEqual(h.ws.sent[h.ws.sent.length - 1], { type: "turn.end", turnId: 1, chatId: 7, reason: "manual" });
});

test("voice-client-socket L1: sendFrame builds kind frames on an open socket only; turn.closed dispatched with accept guards", () => {
	const h = makeSock(7);
	h.sock.sendStt("QUJD", "audio/wav"); // turn 1; ws created open
	const turnId = h.sock.beginTurn();
	assert.equal(h.sock.sendFrame(1, turnId, new Uint8Array([1, 2, 3, 4])), true);
	const frame = parseVoiceBinaryFrame(h.ws.rawSent[h.ws.rawSent.length - 1]);
	assert.equal(frame?.kind, 1);
	assert.equal(frame?.turnId, turnId);
	assert.deepEqual([...(frame?.payload ?? [])], [1, 2, 3, 4]);
	h.ws.readyState = 3;
	const before = h.ws.rawSent.length;
	assert.equal(h.sock.sendFrame(1, turnId, new Uint8Array([9])), false);
	assert.equal(h.ws.rawSent.length, before, "frames never queue on a closed socket");
	h.ws.readyState = 1;
	assert.equal(h.sock.handleMessageData(JSON.stringify({ type: "turn.closed", turnId, chatId: 7 })), true);
	assert.deepEqual(h.turnClosed, [{ type: "turn.closed", turnId, chatId: 7 }]);
	assert.equal(h.sock.handleMessageData(JSON.stringify({ type: "turn.closed", turnId, chatId: 999 })), false, "other-chat close dropped");
	h.sock.beginTurn(); // advance latestTurn past turnId
	assert.equal(h.sock.handleMessageData(JSON.stringify({ type: "turn.closed", turnId, chatId: 7 })), false, "stale close dropped");
	assert.equal(h.turnClosed.length, 1);
});

test("voice-client-socket B1: playback.paused/resumed carry the explicit turn and chatId", () => {
	const h = makeSock(7);
	h.sock.sendStt("QUJD", "audio/wav"); // turn 1; socket open
	assert.equal(h.sock.sendPlaybackPaused(11), true);
	assert.deepEqual(h.ws.sent[h.ws.sent.length - 1], { type: "playback.paused", turnId: 11, chatId: 7 });
	assert.equal(h.sock.sendPlaybackPaused(11, 4800.9), true);
	assert.deepEqual(h.ws.sent[h.ws.sent.length - 1], { type: "playback.paused", turnId: 11, chatId: 7, playedSamples: 4800 }, "B2: a finite played count rides along, floored");
	assert.equal(h.sock.sendPlaybackPaused(11, -5), true);
	assert.deepEqual(h.ws.sent[h.ws.sent.length - 1], { type: "playback.paused", turnId: 11, chatId: 7 }, "B2: a negative count is omitted, never sent");
	assert.equal(h.sock.sendPlaybackResumed(11), true);
	assert.deepEqual(h.ws.sent[h.ws.sent.length - 1], { type: "playback.resumed", turnId: 11, chatId: 7 });
	const n = h.ws.sent.length;
	assert.equal(h.sock.sendPlaybackPaused("11" as never), false);
	assert.equal(h.ws.sent.length, n);
});

test("voice-client-socket B1: interrupt.* for the old turn is dispatched after a newer turn began; other chat dropped", () => {
	const h = makeSock(7);
	h.sock.sendStt("QUJD", "audio/wav"); // turn 1
	const t2 = h.sock.beginTurn(); // turn 2 is now latest
	assert.equal(h.sock.handleMessageData(JSON.stringify({ type: "interrupt.confirm", turnId: 1, chatId: 7 })), true);
	assert.deepEqual(h.interrupts, [{ type: "interrupt.confirm", turnId: 1, chatId: 7 }]);
	assert.equal(h.sock.handleMessageData(JSON.stringify({ type: "interrupt.cancel", turnId: 1, chatId: 999 })), false);
	assert.equal(h.interrupts.length, 1, "other-chat interrupt dropped");
	assert.equal(h.sock.handleMessageData(JSON.stringify({ type: "turn.closed", turnId: t2, chatId: 7 })), true);
});
