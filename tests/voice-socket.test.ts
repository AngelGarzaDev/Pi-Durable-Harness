// Voice socket session core (PLAN V0-2): STT/TTS with ids on /ws/voice, the
// stale-turn/other-chat gate, supersede-aborts-older, and the moved cap tests
// from ws-router (real VoiceClient, fake fetch). No real socket: the session is
// driven directly with JSON strings, exactly as attachVoiceSocket delivers them.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
	attachVoiceSocket,
	buildVoiceBinaryFrame,
	createVoiceSocketSession,
	parseVoiceBinaryFrame,
	type VoiceClientLike,
} from "../src/ws/voice-socket.ts";
import { MAX_AUDIO_BYTES, MAX_SPEECH_CHARS, VoiceClient, VoiceError } from "../src/integrations/voice.ts";

type Sent = Record<string, unknown>;

function deferred<T>() {
	let resolve!: (value: T) => void;
	let reject!: (error: unknown) => void;
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

function abortError(): Error {
	const e = new Error("aborted");
	e.name = "AbortError";
	return e;
}

function makeSession(client: VoiceClientLike, now: () => number = () => 1000) {
	const sent: Sent[] = [];
	const logs: string[] = [];
	const session = createVoiceSocketSession({
		getVoiceClient: () => client,
		send: (msg) => sent.push(msg as Sent),
		publicError: () => "generic failure",
		now,
		log: (line) => logs.push(line),
	});
	return { session, sent, logs };
}

const j = (v: unknown): string => JSON.stringify(v);
const clip = Buffer.from("fake-clip").toString("base64");

test("voice-socket stt: success replies voice-text with ids echoed", async () => {
	const seen: unknown[] = [];
	const client: VoiceClientLike = {
		transcribe: async (audio, mime, language, signal) => {
			seen.push([audio.toString(), mime, language, typeof signal]);
			return "hello there";
		},
		speak: async () => Buffer.alloc(0),
	};
	const { session, sent } = makeSession(client);
	await session.handleMessage(
		j({ type: "voice.stt", turnId: 1, chatId: 42, requestId: "r1", audio: clip, mime: "audio/wav" }),
		false,
	);
	assert.deepEqual(sent, [
		{ type: "voice-text", turnId: 1, chatId: 42, requestId: "r1", text: "hello there" },
	]);
	assert.deepEqual(seen, [["fake-clip", "audio/wav", "en", "object"]]);
});

test("voice-socket tts: success replies voice-audio base64 with ids echoed", async () => {
	const wav = Buffer.from("RIFF0000WAVEfmt ", "ascii");
	const client: VoiceClientLike = {
		transcribe: async () => "",
		speak: async (text, signal) => {
			assert.equal(text, "Hello.");
			assert.ok(signal instanceof AbortSignal);
			return wav;
		},
	};
	const { session, sent } = makeSession(client);
	await session.handleMessage(
		j({ type: "voice.tts", turnId: 3, chatId: null, requestId: "r9", text: "Hello." }),
		false,
	);
	assert.deepEqual(sent, [
		{
			type: "voice-audio",
			turnId: 3,
			chatId: null,
			requestId: "r9",
			audio: wav.toString("base64"),
			mime: "audio/wav",
		},
	]);
});

test("voice-socket validation: missing recording and non-string text are refused with ids", async () => {
	let sttCalls = 0;
	let ttsCalls = 0;
	const client: VoiceClientLike = {
		transcribe: async () => {
			sttCalls++;
			return "";
		},
		speak: async () => {
			ttsCalls++;
			return Buffer.alloc(0);
		},
	};
	const { session, sent } = makeSession(client);
	await session.handleMessage(j({ type: "voice.stt", turnId: 1, chatId: 5, requestId: "a", audio: 42, mime: "audio/wav" }), false);
	await session.handleMessage(j({ type: "voice.tts", turnId: 1, chatId: 5, requestId: "b", text: 42 }), false);
	assert.deepEqual(sent, [
		{ type: "result", ok: false, error: "No recording was sent.", turnId: 1, chatId: 5, requestId: "a" },
		{ type: "result", ok: false, error: "Nothing to read.", turnId: 1, chatId: 5, requestId: "b" },
	]);
	assert.equal(sttCalls, 0);
	assert.equal(ttsCalls, 0);
});

test("voice-socket validation: an oversize base64 recording is refused before any STT call", async () => {
	let sttCalls = 0;
	const client: VoiceClientLike = {
		transcribe: async () => {
			sttCalls++;
			return "";
		},
		speak: async () => Buffer.alloc(0),
	};
	const { session, sent } = makeSession(client);
	const huge = "A".repeat(Math.ceil((MAX_AUDIO_BYTES * 4) / 3) + 5);
	await session.handleMessage(j({ type: "voice.stt", turnId: 1, chatId: null, audio: huge, mime: "audio/wav" }), false);
	assert.equal(sent.length, 1);
	assert.equal(sent[0].error, "The recording is too large.");
	assert.equal(sttCalls, 0);
});

test("voice-socket: a newer STT supersedes the older one silently (older result never sent)", async () => {
	const first = deferred<string>();
	const signals: AbortSignal[] = [];
	let calls = 0;
	const client: VoiceClientLike = {
		transcribe: async (_audio, _mime, _lang, signal) => {
			signals.push(signal!);
			calls++;
			return calls === 1 ? first.promise : "second";
		},
		speak: async () => Buffer.alloc(0),
	};
	const { session, sent } = makeSession(client);
	const p1 = session.handleMessage(
		j({ type: "voice.stt", turnId: 1, chatId: null, requestId: "a", audio: clip, mime: "audio/wav" }),
		false,
	);
	await session.handleMessage(
		j({ type: "voice.stt", turnId: 2, chatId: null, requestId: "b", audio: clip, mime: "audio/wav" }),
		false,
	);
	assert.equal(signals[0].aborted, true);
	assert.deepEqual(sent, [
		{ type: "voice-text", turnId: 2, chatId: null, requestId: "b", text: "second" },
	]);
	first.resolve("old");
	await p1;
	assert.equal(sent.length, 1, "the superseded STT result is dropped silently");
});

test("voice-socket: a stale-turn reply is dropped (no new provider call)", async () => {
	let speakCalls = 0;
	const client: VoiceClientLike = {
		transcribe: async () => "",
		speak: async () => {
			speakCalls++;
			return Buffer.from("RIFF0000WAVEfmt ", "ascii");
		},
	};
	const { session, sent } = makeSession(client);
	await session.handleMessage(j({ type: "voice.tts", turnId: 2, chatId: 1, text: "new" }), false);
	await session.handleMessage(j({ type: "voice.tts", turnId: 1, chatId: 1, text: "stale" }), false);
	assert.equal(speakCalls, 1);
	assert.equal(sent.length, 1);
	assert.equal(sent[0].type, "voice-audio");
});

test("voice-socket: a same-turn message for another chat is dropped", async () => {
	let speakCalls = 0;
	const client: VoiceClientLike = {
		transcribe: async () => "",
		speak: async () => {
			speakCalls++;
			return Buffer.from("RIFF0000WAVEfmt ", "ascii");
		},
	};
	const { session, sent } = makeSession(client);
	await session.handleMessage(j({ type: "voice.tts", turnId: 1, chatId: 1, text: "mine" }), false);
	await session.handleMessage(j({ type: "voice.tts", turnId: 1, chatId: 2, text: "other chat" }), false);
	assert.equal(speakCalls, 1);
	assert.equal(sent.length, 1);
});

test("voice-socket: interrupt.confirm aborts in-flight TTS silently", async () => {
	const signals: AbortSignal[] = [];
	const client: VoiceClientLike = {
		transcribe: async () => "",
		speak: (_text, signal) => {
			signals.push(signal!);
			return new Promise<Buffer>((_res, rej) => {
				signal!.addEventListener("abort", () => rej(abortError()));
			});
		},
	};
	const { session, sent } = makeSession(client);
	const p1 = session.handleMessage(j({ type: "voice.tts", turnId: 1, chatId: null, text: "long" }), false);
	await session.handleMessage(j({ type: "interrupt.confirm", turnId: 1, chatId: null }), false);
	await p1;
	assert.equal(signals[0].aborted, true);
	assert.deepEqual(sent, [], "the aborted TTS gets no reply on the voice socket");
});

test("voice-socket: turn.end with reason manual aborts in-flight STT", async () => {
	const signals: AbortSignal[] = [];
	const client: VoiceClientLike = {
		transcribe: (_audio, _mime, _lang, signal) => {
			signals.push(signal!);
			return new Promise<string>((_res, rej) => {
				signal!.addEventListener("abort", () => rej(abortError()));
			});
		},
		speak: async () => Buffer.alloc(0),
	};
	const { session, sent } = makeSession(client);
	const p1 = session.handleMessage(j({ type: "voice.stt", turnId: 1, chatId: null, audio: clip, mime: "audio/wav" }), false);
	await session.handleMessage(j({ type: "turn.end", turnId: 1, chatId: null, reason: "manual" }), false);
	await p1;
	assert.equal(signals[0].aborted, true);
	assert.deepEqual(sent, []);
});

test("voice-socket errors: VoiceError text passes through; other errors are publicError'd", async () => {
	const voiceDown: VoiceClientLike = {
		transcribe: async () => {
			throw new VoiceError("The speech server could not be reached.");
		},
		speak: async () => Buffer.alloc(0),
	};
	const a = makeSession(voiceDown);
	await a.session.handleMessage(j({ type: "voice.stt", turnId: 1, chatId: null, audio: clip, mime: "audio/wav" }), false);
	assert.equal(a.sent[0].error, "The speech server could not be reached.");

	const boom: VoiceClientLike = {
		transcribe: async () => "",
		speak: async () => {
			throw new Error("secret internals");
		},
	};
	const b = makeSession(boom);
	await b.session.handleMessage(j({ type: "voice.tts", turnId: 1, chatId: null, text: "hi" }), false);
	assert.equal(b.sent[0].error, "generic failure");
});

test("voice-socket cap (real VoiceClient): oversize text refused before any fetch; at-cap text spoken", async () => {
	let calls = 0;
	const fetchImpl = (async () => {
		calls++;
		return new Response(Buffer.from("RIFF0000WAVEfmt ", "ascii"));
	}) as unknown as typeof fetch;
	const voice = new VoiceClient({
		ttsBaseUrl: "http://example.invalid/",
		sttBaseUrl: "",
		sttModel: "",
		ttsModel: "chatterbox-turbo",
		fetchImpl,
	});
	const client: VoiceClientLike = {
		transcribe: (audio, mime, language, signal) => voice.transcribe(audio, mime, language, signal),
		speak: (text, signal) => voice.speak(text, signal),
	};
	const { session, sent } = makeSession(client);
	await session.handleMessage(
		j({ type: "voice.tts", turnId: 1, chatId: null, requestId: "big", text: "a".repeat(MAX_SPEECH_CHARS + 1) }),
		false,
	);
	assert.deepEqual(sent, [
		{
			type: "result",
			ok: false,
			error: "That reply is too long to read aloud.",
			turnId: 1,
			chatId: null,
			requestId: "big",
		},
	]);
	assert.equal(calls, 0);
	await session.handleMessage(
		j({ type: "voice.tts", turnId: 1, chatId: null, requestId: "cap", text: "a".repeat(MAX_SPEECH_CHARS) }),
		false,
	);
	assert.equal(calls, 1);
	assert.equal(sent.length, 2);
	assert.equal(sent[1].type, "voice-audio");
	assert.equal(sent[1].requestId, "cap");
});

test("voice-socket: turn.closed flushes exactly one timing line per turn", async () => {
	const client: VoiceClientLike = {
		transcribe: async () => "",
		speak: async () => Buffer.alloc(0),
	};
	const { session, logs } = makeSession(client);
	await session.handleMessage(
		j({
			type: "timing",
			turnId: 1,
			chatId: 5,
			marks: { speechEnd: 1000, transcriptReady: 1250, runStarted: 1300 },
		}),
		false,
	);
	await session.handleMessage(j({ type: "turn.closed", turnId: 1, chatId: 5 }), false);
	assert.equal(logs.length, 1);
	assert.match(logs[0], /^voice-timing turn=1 chat=5 /);
	assert.match(logs[0], /speechToTranscriptMs=250/);
	assert.match(logs[0], /transcriptToRunMs=50/);
	assert.match(logs[0], /runToFirstTextMs=-/);
	await session.handleMessage(j({ type: "turn.closed", turnId: 1, chatId: 5 }), false);
	assert.equal(logs.length, 1, "a repeated turn.closed must not log a second empty line");
});

test("voice-socket: malformed JSON, unknown types, and bad ids get result errors", async () => {
	const client: VoiceClientLike = {
		transcribe: async () => "",
		speak: async () => Buffer.alloc(0),
	};
	const { session, sent } = makeSession(client);
	await session.handleMessage("{not json", false);
	assert.deepEqual(sent[0], { type: "result", ok: false, error: "bad json" });
	await session.handleMessage(j({ type: "bogus", turnId: 1, chatId: null, requestId: "u1" }), false);
	assert.equal(sent[1].error, "unknown message");
	assert.equal(sent[1].requestId, "u1");
	// Speech message without turn/chat ids: refused, requestId (only) echoed.
	await session.handleMessage(j({ type: "voice.stt", requestId: "bad1", audio: clip, mime: "audio/wav" }), false);
	assert.deepEqual(sent[2], { type: "result", ok: false, error: "Bad voice message.", requestId: "bad1" });
});

test("voice-socket binary frames: build/parse roundtrip; short and bad-kind frames are null", () => {
	const frame = buildVoiceBinaryFrame(1, 513, Buffer.from([1, 2, 3]));
	const parsed = parseVoiceBinaryFrame(frame);
	assert.equal(parsed?.kind, 1);
	assert.equal(parsed?.turnId, 513);
	assert.deepEqual(parsed?.payload, Buffer.from([1, 2, 3]));
	assert.equal(parseVoiceBinaryFrame(Buffer.from([1, 2])), null);
	assert.equal(parseVoiceBinaryFrame(buildVoiceBinaryFrame(9, 1, Buffer.alloc(0))), null);
});

test("voice-socket binary: a newer-turn binary frame supersedes in-flight work (stub gate)", async () => {
	const signals: AbortSignal[] = [];
	const client: VoiceClientLike = {
		transcribe: async () => "",
		speak: (_text, signal) => {
			signals.push(signal!);
			return new Promise<Buffer>((_res, rej) => {
				signal!.addEventListener("abort", () => rej(abortError()));
			});
		},
	};
	const { session, sent } = makeSession(client);
	const p1 = session.handleMessage(j({ type: "voice.tts", turnId: 1, chatId: null, text: "long" }), false);
	await session.handleMessage(buildVoiceBinaryFrame(1, 2, Buffer.alloc(4)), true);
	await p1;
	assert.equal(signals[0].aborted, true);
	assert.deepEqual(sent, []);
});

test("voice-socket: a spontaneous AbortError is silent and does not wedge the next request", async () => {
	let attempt = 0;
	const client: VoiceClientLike = {
		transcribe: async () => {
			attempt++;
			if (attempt === 1) throw abortError();
			return "second try";
		},
		speak: async () => Buffer.alloc(0),
	};
	const { session, sent } = makeSession(client);
	await session.handleMessage(j({ type: "voice.stt", turnId: 1, chatId: 7, requestId: "s1", audio: clip, mime: "audio/wav" }), false);
	assert.equal(sent.length, 0, "a spontaneous abort is silent, like a superseded request");
	await session.handleMessage(j({ type: "voice.stt", turnId: 1, chatId: 7, requestId: "s2", audio: clip, mime: "audio/wav" }), false);
	assert.equal(sent.length, 1);
	assert.equal(sent[0].type, "voice-text");
	assert.match(JSON.stringify(sent[0]), /second try/);
});

test("voice-socket: an abandoned turn is evicted on advance; its late turn.closed logs nothing", async () => {
	const client: VoiceClientLike = {
		transcribe: async () => "",
		speak: async () => Buffer.alloc(0),
	};
	const { session, logs } = makeSession(client);
	await session.handleMessage(j({ type: "timing", turnId: 1, chatId: 5, marks: { speechEnd: 1000, transcriptReady: 1250 } }), false);
	await session.handleMessage(j({ type: "timing", turnId: 2, chatId: 5, marks: { speechEnd: 1000, transcriptReady: 1400 } }), false);
	await session.handleMessage(j({ type: "turn.closed", turnId: 1, chatId: 5 }), false);
	assert.equal(logs.length, 0, "the abandoned turn's late close is stale and logs nothing");
	await session.handleMessage(j({ type: "turn.closed", turnId: 2, chatId: 5 }), false);
	assert.equal(logs.length, 1);
	assert.match(logs[0], /^voice-timing turn=2 chat=5 /);
	assert.match(logs[0], /speechToTranscriptMs=400/);
});

test("voice-socket S1a: reply.start starts the streamed reply once; its audio marks firstTtsAudioByte; interrupt aborts it", async () => {
	const sent: Sent[] = [];
	const logs: string[] = [];
	const frames: Buffer[] = [];
	let release!: () => void;
	const gate = new Promise<void>((resolve) => { release = resolve; });
	let seen: { turnId: number; chatId: unknown; signal: AbortSignal } | undefined;
	let t = 1000;
	const client: VoiceClientLike = { transcribe: async () => "", speak: async () => Buffer.alloc(0) };
	const session = createVoiceSocketSession({
		getVoiceClient: () => client,
		send: (msg) => sent.push(msg as Sent),
		publicError: () => "generic failure",
		now: () => t,
		log: (line) => logs.push(line),
		sendAudio: (frame) => frames.push(frame),
		startReply: async (req) => {
			seen = { turnId: req.turnId, chatId: req.chatId, signal: req.signal };
			req.sendAudio(buildVoiceBinaryFrame(2, req.turnId, Buffer.alloc(4)));
			await gate;
		},
	});
	await session.handleMessage(j({ type: "timing", turnId: 3, chatId: 7, marks: { firstModelText: 1000 } }), false);
	t = 1250;
	await session.handleMessage(j({ type: "reply.start", turnId: 3, chatId: 7 }), false);
	assert.equal(seen?.turnId, 3);
	assert.equal(seen?.chatId, 7);
	assert.ok(seen !== undefined && seen.signal instanceof AbortSignal && !seen.signal.aborted, "the speaker gets a live AbortSignal");
	assert.equal(frames.length, 1, "the first streamed frame is forwarded");
	assert.equal(parseVoiceBinaryFrame(frames[0])?.kind, 2);
	assert.equal(parseVoiceBinaryFrame(frames[0])?.turnId, 3);
	await session.handleMessage(j({ type: "interrupt.confirm", turnId: 3, chatId: 7 }), false);
	assert.equal(seen?.signal.aborted, true, "interrupt.confirm aborts the streamed reply");
	release();
	await session.handleMessage(j({ type: "turn.closed", turnId: 3, chatId: 7 }), false);
	assert.equal(logs.length, 1);
	assert.match(logs[0], /firstTextToTtsMs=250/, "streamed audio marks firstTtsAudioByte in the turn timing");
});

test("voice-socket S1a: reply.start with no speaker attached stays a silent stub", async () => {
	const client: VoiceClientLike = { transcribe: async () => "", speak: async () => Buffer.alloc(0) };
	const { session, sent } = makeSession(client);
	await session.handleMessage(j({ type: "reply.start", turnId: 1, chatId: 7 }), false);
	assert.equal(sent.length, 0);
});

test("voice-socket S1a: a superseding turn aborts the in-flight streamed reply", async () => {
	let release!: () => void;
	const gate = new Promise<void>((resolve) => { release = resolve; });
	let seenSignal: AbortSignal | undefined;
	const client: VoiceClientLike = { transcribe: async () => "", speak: async () => Buffer.alloc(0) };
	const session = createVoiceSocketSession({
		getVoiceClient: () => client,
		send: () => {},
		publicError: () => "generic failure",
		now: () => 1000,
		log: () => {},
		sendAudio: () => {},
		startReply: async (req) => { seenSignal = req.signal; await gate; },
	});
	await session.handleMessage(j({ type: "reply.start", turnId: 1, chatId: 7 }), false);
	assert.ok(seenSignal !== undefined && !seenSignal.aborted);
	await session.handleMessage(j({ type: "turn.start", turnId: 2, chatId: 7 }), false);
	assert.equal(seenSignal?.aborted, true, "superseding aborts the streamed reply silently");
	release();
});

test("voice-socket S1a attach: server-style deps (startReply, no sendAudio) still stream frames to the socket", async () => {
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	const frames: Buffer[] = [];
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	const handlers = new Map<string, (...args: any[]) => void>();
	const socket = {
		OPEN: 1,
		readyState: 1,
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		on: (event: string, cb: (...args: any[]) => void) => { handlers.set(event, cb); },
		send: (data: unknown) => { frames.push(Buffer.from(data as Buffer)); },
		ping: () => {},
		terminate: () => {},
	};
	let connection: ((sock: unknown) => void) | undefined;
	const wss = {
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		on: (event: string, cb: (...args: any[]) => void) => {
			if (event === "connection") connection = cb as (sock: unknown) => void;
		},
	};
	const client: VoiceClientLike = { transcribe: async () => "", speak: async () => Buffer.alloc(0) };
	attachVoiceSocket(wss as never, {
		getVoiceClient: () => client,
		publicError: () => "generic failure",
		pingMs: 60000,
		startReply: async (req) => { req.sendAudio(buildVoiceBinaryFrame(2, req.turnId, Buffer.alloc(4))); },
	});
	assert.ok(connection !== undefined);
	connection(socket);
	const onMessage = handlers.get("message");
	assert.ok(onMessage !== undefined);
	onMessage(JSON.stringify({ type: "reply.start", turnId: 4, chatId: 7 }), false);
	for (let i = 0; i < 200 && frames.length === 0; i++) await new Promise((r) => setTimeout(r, 5));
	assert.equal(frames.length, 1, "attach supplies the socket-bound sendAudio when startReply is present");
	assert.equal(parseVoiceBinaryFrame(frames[0])?.kind, 2);
	assert.equal(parseVoiceBinaryFrame(frames[0])?.turnId, 4);
	handlers.get("close")?.();
});
