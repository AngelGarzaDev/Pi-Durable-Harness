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

// --- T1: binary turn buffering, early transcripts, server-side turn close ---

function makeTurnSession(done: boolean, transcript: string, fallbackMs = 3000) {
	const sent: Sent[] = [];
	const logs: string[] = [];
	const submitted: Array<[unknown, string]> = [];
	const client: VoiceClientLike = {
		transcribe: async () => transcript,
		speak: async () => Buffer.alloc(0),
	};
	const session = createVoiceSocketSession({
		getVoiceClient: () => client,
		send: (msg) => sent.push(msg as Sent),
		publicError: () => "generic failure",
		log: (line) => logs.push(line),
		getTurnClient: () => ({ check: async () => ({ done }) }),
		turnFallbackSilenceMs: fallbackMs,
		submitSpoken: (chatId, text) => {
			submitted.push([chatId, text]);
		},
	});
	return { session, sent, logs, submitted };
}

async function flushTurns(ms = 30): Promise<void> {
	await new Promise((resolve) => setTimeout(resolve, ms));
}

test("voice-socket T1: silence done closes with transcript.final + turn.closed and one spoken submit", async () => {
	const { session, sent, submitted } = makeTurnSession(true, "hello turn");
	await session.handleMessage(j({ type: "turn.start", turnId: 1, chatId: 42 }), false);
	await session.handleMessage(buildVoiceBinaryFrame(1, 1, Buffer.alloc(64000, 7)), true);
	await session.handleMessage(buildVoiceBinaryFrame(1, 1, Buffer.alloc(32000, 7)), true);
	await session.handleMessage(j({ type: "turn.end", turnId: 1, chatId: 42, reason: "silence" }), false);
	await flushTurns(60);
	const finalIdx = sent.findIndex((m) => m.type === "transcript.final");
	const closedIdx = sent.findIndex((m) => m.type === "turn.closed");
	assert.notEqual(finalIdx, -1, "server emits transcript.final on close");
	assert.notEqual(closedIdx, -1, "server emits turn.closed on close");
	assert.ok(finalIdx < closedIdx, "transcript.final is sent before turn.closed");
	assert.deepEqual(sent[finalIdx], { type: "transcript.final", turnId: 1, chatId: 42, text: "hello turn" });
	assert.deepEqual(sent[closedIdx], { type: "turn.closed", turnId: 1, chatId: 42 });
	assert.deepEqual(submitted, [[42, "hello turn"]], "the final transcript is submitted spoken exactly once");
});

test("voice-socket T1: an empty transcript closes the turn without submitting", async () => {
	const { session, sent, submitted } = makeTurnSession(true, "  ");
	await session.handleMessage(j({ type: "turn.start", turnId: 1, chatId: 42 }), false);
	await session.handleMessage(buildVoiceBinaryFrame(1, 1, Buffer.alloc(32000, 7)), true);
	await session.handleMessage(j({ type: "turn.end", turnId: 1, chatId: 42, reason: "silence" }), false);
	await flushTurns(60);
	const fin = sent.find((m) => m.type === "transcript.final");
	assert.deepEqual(fin, { type: "transcript.final", turnId: 1, chatId: 42, text: "" });
	assert.ok(sent.some((m) => m.type === "turn.closed" && m.turnId === 1), "turn.closed still emitted");
	assert.deepEqual(submitted, [], "empty text is never submitted");
});

test("voice-socket T1: a stale binary frame after turn advance is dropped, never transcribed", async () => {
	const { session, sent, submitted } = makeTurnSession(true, "hello turn");
	await session.handleMessage(j({ type: "turn.start", turnId: 1, chatId: 42 }), false);
	await session.handleMessage(buildVoiceBinaryFrame(1, 1, Buffer.alloc(32000, 7)), true);
	await session.handleMessage(j({ type: "turn.start", turnId: 2, chatId: 42 }), false);
	await session.handleMessage(buildVoiceBinaryFrame(1, 1, Buffer.alloc(32000, 9)), true);
	await session.handleMessage(j({ type: "turn.end", turnId: 2, chatId: 42, reason: "silence" }), false);
	await flushTurns(60);
	assert.equal(sent.some((m) => m.type === "transcript.final" && m.turnId === 1), false, "the abandoned turn emits no final");
	assert.deepEqual(sent.find((m) => m.type === "transcript.final"), { type: "transcript.final", turnId: 2, chatId: 42, text: "" });
	assert.deepEqual(submitted, []);
});

test("voice-socket T1: a not-done verdict closes after the fallback quiet budget, then submits", async () => {
	const { session, sent, submitted } = makeTurnSession(false, "hello turn", 40);
	await session.handleMessage(j({ type: "turn.start", turnId: 1, chatId: 42 }), false);
	await session.handleMessage(buildVoiceBinaryFrame(1, 1, Buffer.alloc(32000, 7)), true);
	await session.handleMessage(j({ type: "turn.end", turnId: 1, chatId: 42, reason: "silence" }), false);
	await flushTurns(200);
	assert.ok(sent.some((m) => m.type === "turn.closed" && m.turnId === 1), "the fallback timer closes the turn anyway");
	assert.deepEqual(submitted, [[42, "hello turn"]]);
});

async function until(fn: () => boolean, ms = 2000): Promise<void> {
	const startedAt = Date.now();
	while (!fn()) {
		if (Date.now() - startedAt > ms) throw new Error("until: condition never became true");
		await new Promise((resolve) => setTimeout(resolve, 5));
	}
}

test("voice-socket T1: a manual turn.end closes with final + closed and submits the transcript", async () => {
	const { session, sent, submitted } = makeTurnSession(true, "hello manual");
	await session.handleMessage(j({ type: "turn.start", turnId: 1, chatId: 42 }), false);
	await session.handleMessage(buildVoiceBinaryFrame(1, 1, Buffer.alloc(32000, 7)), true);
	await session.handleMessage(j({ type: "turn.end", turnId: 1, chatId: 42, reason: "manual" }), false);
	await until(() => sent.some((m) => m.type === "turn.closed"));
	assert.deepEqual(sent.find((m) => m.type === "transcript.final"), { type: "transcript.final", turnId: 1, chatId: 42, text: "hello manual" });
	assert.deepEqual(sent.find((m) => m.type === "turn.closed"), { type: "turn.closed", turnId: 1, chatId: 42 });
	assert.deepEqual(submitted, [[42, "hello manual"]], "a manual close submits the final transcript spoken exactly once");
});

test("voice-socket T1: a failing final transcription still closes the turn, with a result error and no submit", async () => {
	const sent: Sent[] = [];
	const submitted: Array<[unknown, string]> = [];
	const client: VoiceClientLike = {
		transcribe: async () => {
			throw new Error("stt down");
		},
		speak: async () => Buffer.alloc(0),
	};
	const session = createVoiceSocketSession({
		getVoiceClient: () => client,
		send: (msg) => sent.push(msg as Sent),
		publicError: () => "generic failure",
		getTurnClient: () => ({ check: async () => ({ done: true }) }),
		submitSpoken: (chatId, text) => {
			submitted.push([chatId, text]);
		},
	});
	await session.handleMessage(j({ type: "turn.start", turnId: 1, chatId: 42 }), false);
	await session.handleMessage(buildVoiceBinaryFrame(1, 1, Buffer.alloc(32000, 7)), true);
	await session.handleMessage(j({ type: "turn.end", turnId: 1, chatId: 42, reason: "silence" }), false);
	await until(() => sent.some((m) => m.type === "turn.closed"));
	assert.deepEqual(sent.find((m) => m.type === "result"), { type: "result", ok: false, error: "generic failure", turnId: 1, chatId: 42 }, "the failure surfaces as a result error carrying the turn ids");
	assert.deepEqual(sent.find((m) => m.type === "turn.closed"), { type: "turn.closed", turnId: 1, chatId: 42 });
	assert.deepEqual(submitted, [], "nothing is submitted when the final transcription fails");
});

test("voice-socket T1: the silence check receives exactly the last 8 seconds when more was buffered", async () => {
	const seen: number[] = [];
	const sent: Sent[] = [];
	const submitted: Array<[unknown, string]> = [];
	const client: VoiceClientLike = {
		transcribe: async () => "long turn",
		speak: async () => Buffer.alloc(0),
	};
	const session = createVoiceSocketSession({
		getVoiceClient: () => client,
		send: (msg) => sent.push(msg as Sent),
		publicError: () => "generic failure",
		getTurnClient: () => ({
			check: async (pcm: Buffer) => {
				seen.push(pcm.length);
				return { done: true };
			},
		}),
		submitSpoken: (chatId, text) => {
			submitted.push([chatId, text]);
		},
	});
	await session.handleMessage(j({ type: "turn.start", turnId: 1, chatId: 42 }), false);
	await session.handleMessage(buildVoiceBinaryFrame(1, 1, Buffer.alloc(300000, 7)), true);
	await session.handleMessage(j({ type: "turn.end", turnId: 1, chatId: 42, reason: "silence" }), false);
	await until(() => submitted.length === 1);
	assert.deepEqual(seen, [256000], "the turn service sees only the last 8 s (256000 bytes), exactly");
	assert.deepEqual(submitted, [[42, "long turn"]]);
});

test("voice-socket T1: a 2 s partial is emitted mid-turn and audio past it gets one final transcription", async () => {
	let calls = 0;
	const sent: Sent[] = [];
	const submitted: Array<[unknown, string]> = [];
	const client: VoiceClientLike = {
		transcribe: async () => {
			calls++;
			return "hello turn";
		},
		speak: async () => Buffer.alloc(0),
	};
	const session = createVoiceSocketSession({
		getVoiceClient: () => client,
		send: (msg) => sent.push(msg as Sent),
		publicError: () => "generic failure",
		getTurnClient: () => ({ check: async () => ({ done: true }) }),
		submitSpoken: (chatId, text) => {
			submitted.push([chatId, text]);
		},
	});
	await session.handleMessage(j({ type: "turn.start", turnId: 1, chatId: 42 }), false);
	await session.handleMessage(buildVoiceBinaryFrame(1, 1, Buffer.alloc(64000, 7)), true);
	await until(() => sent.some((m) => m.type === "transcript.partial"));
	assert.deepEqual(sent.find((m) => m.type === "transcript.partial"), { type: "transcript.partial", turnId: 1, chatId: 42, text: "hello turn" }, "the 2 s partial is emitted while the turn is still open");
	assert.equal(calls, 1, "one partial transcription so far");
	await session.handleMessage(buildVoiceBinaryFrame(1, 1, Buffer.alloc(32000, 7)), true);
	await session.handleMessage(j({ type: "turn.end", turnId: 1, chatId: 42, reason: "silence" }), false);
	await until(() => submitted.length === 1);
	assert.equal(calls, 2, "audio past the partial triggers exactly one final transcription");
	assert.deepEqual(submitted, [[42, "hello turn"]]);
});

test("voice-socket T1: audio from an abandoned turn is never transcribed", async () => {
	let calls = 0;
	const sent: Sent[] = [];
	const submitted: Array<[unknown, string]> = [];
	const client: VoiceClientLike = {
		transcribe: async () => {
			calls++;
			return "hello turn";
		},
		speak: async () => Buffer.alloc(0),
	};
	const session = createVoiceSocketSession({
		getVoiceClient: () => client,
		send: (msg) => sent.push(msg as Sent),
		publicError: () => "generic failure",
		getTurnClient: () => ({ check: async () => ({ done: true }) }),
		submitSpoken: (chatId, text) => {
			submitted.push([chatId, text]);
		},
	});
	await session.handleMessage(j({ type: "turn.start", turnId: 1, chatId: 42 }), false);
	await session.handleMessage(buildVoiceBinaryFrame(1, 1, Buffer.alloc(32000, 7)), true);
	await session.handleMessage(j({ type: "turn.start", turnId: 2, chatId: 42 }), false);
	await session.handleMessage(buildVoiceBinaryFrame(1, 1, Buffer.alloc(32000, 9)), true);
	await session.handleMessage(j({ type: "turn.end", turnId: 2, chatId: 42, reason: "silence" }), false);
	await until(() => sent.some((m) => m.type === "transcript.final"));
	assert.equal(sent.some((m) => m.type === "transcript.final" && m.turnId === 1), false, "the abandoned turn emits no final");
	assert.equal(calls, 0, "the abandoned turn's audio is disposed without ever reaching STT (turn 2 buffered nothing, so its empty finish makes no call either)");
	assert.deepEqual(submitted, []);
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

// --- B2: server barge-in decision wiring (playback.paused -> confirm/cancel) ---

const BARGE_TIMELINE = [
	{ text: "one two three four", startSample: 0, endSample: 1000 },
	{ text: "five six seven eight", startSample: 1000, endSample: 2000 },
];

function makeBargeSession(opts: { transcript: string; transcriptSeq?: string[]; mode?: "stop" | "steer"; playedSamples?: number; timeoutMs?: number; failSubmitOnCall?: number; stopRunThrows?: boolean; deferStop?: boolean } = { transcript: "stop that" }) {
	const sent: Sent[] = [];
	const logs: string[] = [];
	const submitted: Array<[unknown, string]> = [];
	const stopped: unknown[] = [];
	const replySignals: AbortSignal[] = [];
	let transcriptCalls = 0;
	let submitCalls = 0;
	let resolveStop: (() => void) | undefined;
	const stopGate = opts.deferStop ? new Promise<void>((resolve) => { resolveStop = resolve; }) : undefined;
	const client: VoiceClientLike = {
		transcribe: async () => (opts.transcriptSeq ? (opts.transcriptSeq[Math.min(transcriptCalls++, opts.transcriptSeq.length - 1)] ?? "") : opts.transcript),
		speak: async () => Buffer.alloc(0),
	};
	const session = createVoiceSocketSession({
		getVoiceClient: () => client,
		send: (msg) => sent.push(msg as Sent),
		publicError: () => "generic failure",
		log: (line) => logs.push(line),
		getTurnClient: () => ({ check: async () => ({ done: true }) }),
		turnFallbackSilenceMs: 40,
		submitSpoken: (chatId, text) => {
			submitCalls++;
			if (opts.failSubmitOnCall === submitCalls) throw new Error("submit failed");
			submitted.push([chatId, text]);
		},
		sendAudio: () => {},
		startReply: (req) => {
			replySignals.push(req.signal);
			return new Promise<void>((resolve) => {
				if (req.signal.aborted) resolve();
				else req.signal.addEventListener("abort", () => resolve(), { once: true });
			});
		},
		interruptMode: opts.mode ?? "stop",
		interruptTimeoutMs: opts.timeoutMs,
		stopRun: async (chatId) => {
			if (opts.stopRunThrows) throw new Error("stop failed");
			await stopGate;
			stopped.push(chatId);
		},
		getReplyTimeline: () => BARGE_TIMELINE,
	});
	// Scripted flow up to the pause: user turn 1, its streamed reply starts.
	const startReplyTurn = async (): Promise<void> => {
		await session.handleMessage(j({ type: "turn.start", turnId: 1, chatId: 42 }), false);
		await session.handleMessage(j({ type: "reply.start", turnId: 1, chatId: 42 }), false);
	};
	const pauseAndBarge = async (): Promise<void> => {
		const paused: Record<string, unknown> = { type: "playback.paused", turnId: 1, chatId: 42 };
		if (opts.playedSamples !== undefined) paused.playedSamples = opts.playedSamples;
		await session.handleMessage(JSON.stringify(paused), false);
		await session.handleMessage(j({ type: "turn.start", turnId: 2, chatId: 42 }), false);
	};
	const closeBargeTurn = async (): Promise<void> => {
		await session.handleMessage(j({ type: "turn.end", turnId: 2, chatId: 42, reason: "manual" }), false);
		await until(() => sent.some((m) => m.type === "turn.closed" && m.turnId === 2));
	};
	return { session, sent, logs, submitted, stopped, replySignals, startReplyTurn, pauseAndBarge, closeBargeTurn, releaseStop: () => resolveStop?.() };
}

test("voice-socket B2: adoption keeps the reply in flight; a closing 2-word barge confirms before turn.closed, prefixes the heard note, aborts TTS and stops the run (stop mode)", async () => {
	const h = makeBargeSession({ transcript: "stop that", playedSamples: 1500 });
	await h.startReplyTurn();
	await h.pauseAndBarge();
	assert.equal(h.replySignals.length, 1);
	assert.equal(h.replySignals[0].aborted, false, "B2 carve-out: adopting the barge turn must not abort the reply before the decision");
	await h.session.handleMessage(buildVoiceBinaryFrame(1, 2, Buffer.alloc(16000, 7)), true);
	await h.closeBargeTurn();
	const confirmIdx = h.sent.findIndex((m) => m.type === "interrupt.confirm");
	const closedIdx = h.sent.findIndex((m) => m.type === "turn.closed" && m.turnId === 2);
	assert.notEqual(confirmIdx, -1, "interrupt.confirm is sent for the barge close");
	assert.ok(confirmIdx < closedIdx, "the decision lands before the barge turn.closed");
	assert.deepEqual(h.sent[confirmIdx], { type: "interrupt.confirm", turnId: 1, chatId: 42 }, "the decision carries the OLD paused reply turn");
	assert.equal(h.replySignals[0].aborted, true, "confirm aborts the in-flight reply/TTS");
	await flushTurns(30);
	assert.deepEqual(h.stopped, [42], "stop mode stops the run for the chat");
	assert.deepEqual(h.submitted, [[42, "[You were cut off after: \"one two three four five six\"]\nstop that"]], "the heard-text note prefixes the barge turn's spoken submit");
});

test("voice-socket B2 regression: a pending stopRun gates the barge submit and the new reply.start, so the previous message cannot keep playing", async () => {
	const h = makeBargeSession({ transcript: "stop that", playedSamples: 1500, deferStop: true });
	await h.startReplyTurn();
	await h.pauseAndBarge();
	await h.session.handleMessage(buildVoiceBinaryFrame(1, 2, Buffer.alloc(16000, 7)), true);
	await h.closeBargeTurn();
	await flushTurns(30);
	assert.deepEqual(h.stopped, [], "stopRun has not completed yet");
	assert.deepEqual(h.submitted, [], "the barge submit must wait for the stop to land (owner bug: previous message kept playing)");
	// The client asks for the new reply as soon as turn.closed arrives; that must wait too.
	await h.session.handleMessage(j({ type: "reply.start", turnId: 2, chatId: 42 }), false);
	await flushTurns(30);
	assert.equal(h.replySignals.length, 1, "startReply must not attach a new speaker while the old run is still stopping");
	h.releaseStop();
	await until(() => h.submitted.length === 1);
	assert.deepEqual(h.stopped, [42]);
	assert.deepEqual(h.submitted, [[42, "[You were cut off after: \"one two three four five six\"]\nstop that"]]);
	await until(() => h.replySignals.length === 2);
	assert.equal(h.replySignals[1].aborted, false, "the new reply starts once the stop has landed");
});

test("voice-socket B2 regression: closing the session while the stop is pending drops the barge submit", async () => {
	const h = makeBargeSession({ transcript: "stop that", playedSamples: 1500, deferStop: true });
	await h.startReplyTurn();
	await h.pauseAndBarge();
	await h.session.handleMessage(buildVoiceBinaryFrame(1, 2, Buffer.alloc(16000, 7)), true);
	await h.closeBargeTurn();
	h.session.close();
	h.releaseStop();
	await flushTurns(30);
	assert.deepEqual(h.submitted, [], "no submit after the socket goes away, even if the stop lands later");
});

test("voice-socket B2: steer mode confirms without stopping the run", async () => {
	const h = makeBargeSession({ transcript: "stop that", mode: "steer", playedSamples: 1500 });
	await h.startReplyTurn();
	await h.pauseAndBarge();
	await h.session.handleMessage(buildVoiceBinaryFrame(1, 2, Buffer.alloc(16000, 7)), true);
	await h.closeBargeTurn();
	assert.ok(h.sent.some((m) => m.type === "interrupt.confirm" && m.turnId === 1));
	assert.equal(h.replySignals[0].aborted, true, "steer still aborts TTS and drops queued phrases");
	await flushTurns(30);
	assert.deepEqual(h.stopped, [], "steer mode leaves the run alive");
	assert.equal(h.submitted.length, 1);
	assert.ok(String(h.submitted[0][1]).startsWith("[You were cut off after:"), "the heard note rides along in steer mode too");
});

test("voice-socket B2: an acknowledgement-only barge cancels at close, drops its words and keeps the reply speaking", async () => {
	const h = makeBargeSession({ transcript: "yeah", playedSamples: 1500 });
	await h.startReplyTurn();
	await h.pauseAndBarge();
	await h.session.handleMessage(buildVoiceBinaryFrame(1, 2, Buffer.alloc(16000, 7)), true);
	await h.closeBargeTurn();
	const cancelIdx = h.sent.findIndex((m) => m.type === "interrupt.cancel");
	const closedIdx = h.sent.findIndex((m) => m.type === "turn.closed" && m.turnId === 2);
	assert.notEqual(cancelIdx, -1);
	assert.ok(cancelIdx < closedIdx, "interrupt.cancel lands before the barge turn.closed so the client never forces thinking");
	assert.deepEqual(h.sent[cancelIdx], { type: "interrupt.cancel", turnId: 1, chatId: 42 });
	assert.deepEqual(h.submitted, [], "the cancelled turn's words are dropped, never submitted");
	assert.equal(h.replySignals[0].aborted, false, "cancel keeps the server speaking");
	await flushTurns(30);
	assert.deepEqual(h.stopped, []);
});

test("voice-socket B2: ~1 s of speech with no words confirms on duration; the later empty close sends no second decision", async () => {
	const h = makeBargeSession({ transcript: "", playedSamples: 1500 });
	await h.startReplyTurn();
	await h.pauseAndBarge();
	await h.session.handleMessage(buildVoiceBinaryFrame(1, 2, Buffer.alloc(32000, 7)), true);
	assert.ok(h.sent.some((m) => m.type === "interrupt.confirm"), "duration alone confirms while the turn is still open");
	assert.equal(h.replySignals[0].aborted, true);
	await h.closeBargeTurn();
	assert.equal(h.sent.filter((m) => m.type === "interrupt.confirm" || m.type === "interrupt.cancel").length, 1, "exactly one decision for the window");
	assert.deepEqual(h.submitted, [], "an empty transcript submits nothing");
});

test("voice-socket B2: no confirm within the window cancels on timeout and the closing words are still dropped", async () => {
	const h = makeBargeSession({ transcript: "some real words now", playedSamples: 1500, timeoutMs: 40 });
	await h.startReplyTurn();
	await h.pauseAndBarge();
	await until(() => h.sent.some((m) => m.type === "interrupt.cancel"));
	await h.session.handleMessage(buildVoiceBinaryFrame(1, 2, Buffer.alloc(16000, 7)), true);
	await h.closeBargeTurn();
	assert.equal(h.sent.filter((m) => m.type === "interrupt.confirm" || m.type === "interrupt.cancel").length, 1);
	assert.deepEqual(h.submitted, [], "a timed-out window's words are dropped at close");
	assert.equal(h.replySignals[0].aborted, false, "timeout cancel keeps the reply speaking");
});

test("voice-socket B2: without a played-sample count the confirm carries no heard note (never overstated)", async () => {
	const h = makeBargeSession({ transcript: "stop that" });
	await h.startReplyTurn();
	await h.pauseAndBarge();
	await h.session.handleMessage(buildVoiceBinaryFrame(1, 2, Buffer.alloc(16000, 7)), true);
	await h.closeBargeTurn();
	assert.ok(h.sent.some((m) => m.type === "interrupt.confirm"));
	assert.deepEqual(h.submitted, [[42, "stop that"]]);
});

test("voice-socket B2: an unwired session keeps the playback.paused stub (no decisions, normal submit)", async () => {
	const { session, sent, submitted } = makeTurnSession(true, "hello turn");
	await session.handleMessage(j({ type: "turn.start", turnId: 1, chatId: 42 }), false);
	await session.handleMessage(j({ type: "playback.paused", turnId: 1, chatId: 42, playedSamples: 1500 }), false);
	await session.handleMessage(j({ type: "turn.start", turnId: 2, chatId: 42 }), false);
	await session.handleMessage(buildVoiceBinaryFrame(1, 2, Buffer.alloc(32000, 7)), true);
	await session.handleMessage(j({ type: "turn.end", turnId: 2, chatId: 42, reason: "manual" }), false);
	await until(() => sent.some((m) => m.type === "turn.closed" && m.turnId === 2));
	assert.equal(sent.some((m) => String(m.type).startsWith("interrupt.")), false, "no server decisions without B2 wiring");
	assert.deepEqual(submitted, [[42, "hello turn"]], "the turn submits exactly as before B2");
});

test("voice-socket B2 review HIGH: playback.resumed for the pending old turn settles before the fresh drop, so no late confirm can fire", async () => {
	const h = makeBargeSession({ transcript: "stop talking please", playedSamples: 1500 });
	await h.startReplyTurn();
	await h.pauseAndBarge();
	// Client-side 2s timeout path: resumed names the OLD turn (1) while turn 2 is latest.
	await h.session.handleMessage(j({ type: "playback.resumed", turnId: 1, chatId: 42 }), false);
	// A late partial's worth of audio must not confirm now.
	await h.session.handleMessage(buildVoiceBinaryFrame(1, 2, Buffer.alloc(64000, 7)), true);
	await flushTurns(30);
	assert.equal(h.sent.some((m) => m.type === "interrupt.confirm"), false, "no confirm after the client resumed");
	assert.equal(h.replySignals[0].aborted, false, "the reply was never aborted");
	await h.closeBargeTurn();
	assert.deepEqual(h.submitted, [], "the settled-cancelled turn's words are dropped at close");
	await flushTurns(30);
	assert.deepEqual(h.stopped, [], "stopRun is never called");
});

test("voice-socket B2 review LOW: a heard note from a duration-confirm with an empty final prefixes the NEXT spoken submit", async () => {
	const h = makeBargeSession({ transcript: "", transcriptSeq: ["", "hello again", "second message"], playedSamples: 1500 });
	await h.startReplyTurn();
	await h.pauseAndBarge();
	await h.session.handleMessage(buildVoiceBinaryFrame(1, 2, Buffer.alloc(32000, 7)), true); // 1s: duration confirm
	assert.ok(h.sent.some((m) => m.type === "interrupt.confirm"));
	await h.closeBargeTurn();
	assert.deepEqual(h.submitted, [], "the empty barge final submits nothing");
	// The next normal turn's submit carries the retained note.
	await h.session.handleMessage(j({ type: "turn.start", turnId: 3, chatId: 42 }), false);
	await h.session.handleMessage(buildVoiceBinaryFrame(1, 3, Buffer.alloc(16000, 7)), true);
	await h.session.handleMessage(j({ type: "turn.end", turnId: 3, chatId: 42, reason: "manual" }), false);
	await until(() => h.submitted.length === 1);
	assert.deepEqual(h.submitted, [[42, "[You were cut off after: \"one two three four five six\"]\nhello again"]]);
	// Consumed exactly once: the following submit carries no second prefix.
	await h.session.handleMessage(j({ type: "turn.start", turnId: 4, chatId: 42 }), false);
	await h.session.handleMessage(buildVoiceBinaryFrame(1, 4, Buffer.alloc(16000, 7)), true);
	await h.session.handleMessage(j({ type: "turn.end", turnId: 4, chatId: 42, reason: "manual" }), false);
	await until(() => h.submitted.length === 2);
	assert.deepEqual(h.submitted[1], [42, "second message"], "the retained note is cleared by the successful submit that consumed it");
});

test("voice-socket B2 review LOW: adopting the barge turn does not abort an in-flight voice.tts", async () => {
	const sent: Sent[] = [];
	const submitted: Array<[unknown, string]> = [];
	const tts = deferred<Buffer>();
	let ttsSignal: AbortSignal | undefined;
	const client: VoiceClientLike = {
		transcribe: async () => "yeah",
		speak: (_audio, signal) => {
			ttsSignal = signal;
			return tts.promise;
		},
	};
	const session = createVoiceSocketSession({
		getVoiceClient: () => client,
		send: (msg) => sent.push(msg as Sent),
		publicError: () => "generic failure",
		log: () => {},
		getTurnClient: () => ({ check: async () => ({ done: true }) }),
		submitSpoken: (chatId, text) => {
			submitted.push([chatId, text]);
		},
		interruptMode: "stop",
		stopRun: () => {},
	});
	await session.handleMessage(j({ type: "turn.start", turnId: 1, chatId: 42 }), false);
	const speakPromise = session.handleMessage(j({ type: "voice.tts", turnId: 1, chatId: 42, text: "a long reply" }), false);
	void speakPromise.catch(() => {});
	await until(() => ttsSignal !== undefined);
	await session.handleMessage(j({ type: "playback.paused", turnId: 1, chatId: 42, playedSamples: 10 }), false);
	await session.handleMessage(j({ type: "turn.start", turnId: 2, chatId: 42 }), false);
	assert.equal(ttsSignal?.aborted, false, "adoption alone leaves the in-flight TTS running");
	await session.handleMessage(buildVoiceBinaryFrame(1, 2, Buffer.alloc(16000, 7)), true);
	await session.handleMessage(j({ type: "turn.end", turnId: 2, chatId: 42, reason: "manual" }), false);
	await until(() => sent.some((m) => m.type === "turn.closed" && m.turnId === 2));
	assert.ok(sent.some((m) => m.type === "interrupt.cancel"), "ack-only close cancels");
	assert.equal(ttsSignal?.aborted, false, "cancel keeps the TTS phrase alive");
	assert.deepEqual(submitted, []);
	tts.resolve(Buffer.alloc(0));
	await speakPromise.catch(() => {});
});

test("voice-socket B2 review LOW: a stopRun rejection is logged and the confirmed submit still lands", async () => {
	const h = makeBargeSession({ transcript: "stop that", playedSamples: 1500, stopRunThrows: true });
	await h.startReplyTurn();
	await h.pauseAndBarge();
	await h.session.handleMessage(buildVoiceBinaryFrame(1, 2, Buffer.alloc(16000, 7)), true);
	await h.closeBargeTurn();
	await flushTurns(30);
	assert.ok(h.logs.some((l) => l.includes("voice interrupt stopRun failed")), "the rejection surfaces in the session log, not swallowed: " + h.logs.join(" | "));
	assert.deepEqual(h.submitted, [[42, "[You were cut off after: \"one two three four five six\"]\nstop that"]]);
});

test("voice-socket B2 review LOW: a failed submit keeps the retained note for the next successful submit", async () => {
	const h = makeBargeSession({ transcript: "", transcriptSeq: ["", "hello again", "and again"], playedSamples: 1500, failSubmitOnCall: 1 });
	await h.startReplyTurn();
	await h.pauseAndBarge();
	await h.session.handleMessage(buildVoiceBinaryFrame(1, 2, Buffer.alloc(32000, 7)), true);
	await h.closeBargeTurn();
	await h.session.handleMessage(j({ type: "turn.start", turnId: 3, chatId: 42 }), false);
	await h.session.handleMessage(buildVoiceBinaryFrame(1, 3, Buffer.alloc(16000, 7)), true);
	await h.session.handleMessage(j({ type: "turn.end", turnId: 3, chatId: 42, reason: "manual" }), false);
	await until(() => h.sent.some((m) => m.type === "turn.closed" && m.turnId === 3));
	assert.deepEqual(h.submitted, [], "the first submit failed and recorded nothing");
	await h.session.handleMessage(j({ type: "turn.start", turnId: 4, chatId: 42 }), false);
	await h.session.handleMessage(buildVoiceBinaryFrame(1, 4, Buffer.alloc(16000, 7)), true);
	await h.session.handleMessage(j({ type: "turn.end", turnId: 4, chatId: 42, reason: "manual" }), false);
	await until(() => h.submitted.length === 1);
	assert.deepEqual(h.submitted, [[42, "[You were cut off after: \"one two three four five six\"]\nand again"]], "the note survived the failed submit and prefixes this one");
});

test("voice-socket B2 review LOW: a retained heard note prefixes only its own chat's next submit", async () => {
	const h = makeBargeSession({ transcript: "", transcriptSeq: ["", "other chat words", "hello again"], playedSamples: 1500 });
	await h.startReplyTurn();
	await h.pauseAndBarge();
	await h.session.handleMessage(buildVoiceBinaryFrame(1, 2, Buffer.alloc(32000, 7)), true);
	await h.closeBargeTurn();
	await h.session.handleMessage(j({ type: "turn.start", turnId: 3, chatId: 99 }), false);
	await h.session.handleMessage(buildVoiceBinaryFrame(1, 3, Buffer.alloc(16000, 7)), true);
	await h.session.handleMessage(j({ type: "turn.end", turnId: 3, chatId: 99, reason: "manual" }), false);
	await until(() => h.submitted.length === 1);
	assert.deepEqual(h.submitted, [[99, "other chat words"]], "chat 99 does not inherit chat 42's note");
	await h.session.handleMessage(j({ type: "turn.start", turnId: 4, chatId: 42 }), false);
	await h.session.handleMessage(buildVoiceBinaryFrame(1, 4, Buffer.alloc(16000, 7)), true);
	await h.session.handleMessage(j({ type: "turn.end", turnId: 4, chatId: 42, reason: "manual" }), false);
	await until(() => h.submitted.length === 2);
	assert.deepEqual(h.submitted[1], [42, "[You were cut off after: \"one two three four five six\"]\nhello again"], "chat 42's next submit still carries its note");
});
