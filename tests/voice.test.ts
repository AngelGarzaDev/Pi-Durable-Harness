// VoiceClient (V1): request shapes for audio.cpp STT and TTS, limits, and error texts. A real local HTTP server
// stands in for audio.cpp, so the multipart body is parsed by a real server. Nothing here contacts the LAN server.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type IncomingMessage } from "node:http";
import { VoiceClient, VoiceError, MAX_AUDIO_BYTES, MAX_SPEECH_CHARS, DEFAULT_TIMEOUT_MS, STT_TIMEOUT_MS } from "../src/integrations/voice.ts";

const wavStub = Buffer.from("RIFF0000WAVEfmt ", "ascii");

function fakeServer(handler: (req: IncomingMessage, body: Buffer) => { status?: number; type?: string; body: Buffer | string }) {
	const seen: { url: string; method: string; type: string; body: Buffer }[] = [];
	const server = createServer((req, res) => {
		const chunks: Buffer[] = [];
		req.on("data", (c) => chunks.push(c));
		req.on("end", () => {
			const body = Buffer.concat(chunks);
			seen.push({ url: req.url ?? "", method: req.method ?? "", type: req.headers["content-type"] ?? "", body });
			const out = handler(req, body);
			res.writeHead(out.status ?? 200, { "Content-Type": out.type ?? "application/json" });
			res.end(out.body);
		});
	});
	return new Promise<{ base: string; seen: typeof seen; close: () => Promise<void> }>((resolve) => {
		server.listen(0, "127.0.0.1", () => {
			const { port } = server.address() as { port: number };
			resolve({ base: `http://127.0.0.1:${port}/`, seen, close: () => new Promise((r) => server.close(() => r())) });
		});
	});
}

// Both bases are explicit; most tests pass the same fake for both services.
const opts = (ttsBase: string, sttBase: string, extra: object = {}) => ({ ttsBaseUrl: ttsBase, sttBaseUrl: sttBase, sttModel: "citrinet-asr", ttsModel: "chatterbox-turbo", ...extra });

test("default timeout is 360s, sized for a full-length reply at RTF 1.0 plus margin", () => {
	assert.equal(DEFAULT_TIMEOUT_MS, 360_000);
});

test("STT timeout is 120s (clips are short), separate from the TTS timeout", () => {
	assert.equal(STT_TIMEOUT_MS, 120_000);
	assert.ok(STT_TIMEOUT_MS < DEFAULT_TIMEOUT_MS);
});

function timeoutError(): Error {
	const e = new Error("timed out");
	e.name = "TimeoutError";
	return e;
}

test("both bases empty: voice is off and each call says its own service is not set up", async () => {
	const v = new VoiceClient(opts("", ""));
	assert.equal(v.ttsAvailable, false);
	assert.equal(v.sttAvailable, false);
	assert.equal(v.available, false);
	await assert.rejects(v.speak("hi"), (e: unknown) => e instanceof VoiceError && (e as Error).message === "Text-to-speech is not set up (the TTS voice server address is empty).");
	await assert.rejects(v.transcribe(Buffer.from("x"), "audio/webm"), (e: unknown) => e instanceof VoiceError && (e as Error).message === "Speech-to-text is not set up (the STT voice server address is empty).");
});

test("two bases: speak hits only the TTS fake and transcribe only the STT fake", async () => {
	const ttsSrv = await fakeServer((req) => req.url === "/v1/audio/speech" ? { type: "audio/wav", body: Buffer.from("RIFF0000WAVEtts!") } : { body: JSON.stringify({ text: "wrong tts transcription" }) });
	const sttSrv = await fakeServer((req) => req.url === "/v1/audio/transcriptions" ? { body: JSON.stringify({ text: "from stt" }) } : { type: "audio/wav", body: Buffer.from("RIFF0000WAVEwrong") });
	try {
		const v = new VoiceClient(opts(ttsSrv.base, sttSrv.base));
		assert.equal(v.ttsAvailable, true);
		assert.equal(v.sttAvailable, true);
		assert.equal(v.available, true);
		const wav = await v.speak("Hello.");
		assert.deepEqual(wav, Buffer.from("RIFF0000WAVEtts!"));
		assert.deepEqual(ttsSrv.seen.map((s) => s.url), ["/v1/audio/speech"]);
		assert.equal(sttSrv.seen.length, 0, "speak must not reach the STT server");
		const text = await v.transcribe(Buffer.from("fake-webm-bytes"), "audio/webm");
		assert.equal(text, "from stt");
		assert.deepEqual(sttSrv.seen.map((s) => s.url), ["/v1/audio/transcriptions"]);
		assert.equal(ttsSrv.seen.length, 1, "transcribe must not reach the TTS server");
	} finally {
		await Promise.all([ttsSrv.close(), sttSrv.close()]);
	}
});

test("only TTS empty: speak says TTS is not set up, transcribe still works", async () => {
	const sttSrv = await fakeServer(() => ({ body: JSON.stringify({ text: "from stt" }) }));
	try {
		const v = new VoiceClient(opts("", sttSrv.base));
		assert.equal(v.ttsAvailable, false);
		assert.equal(v.sttAvailable, true);
		assert.equal(v.available, true);
		await assert.rejects(v.speak("hi"), (e: unknown) => e instanceof VoiceError && (e as Error).message === "Text-to-speech is not set up (the TTS voice server address is empty).");
		assert.equal(await v.transcribe(Buffer.from("x"), "audio/webm"), "from stt");
	} finally {
		await sttSrv.close();
	}
});

test("only STT empty: transcribe says STT is not set up, speak still works", async () => {
	const ttsSrv = await fakeServer(() => ({ type: "audio/wav", body: wavStub }));
	try {
		const v = new VoiceClient(opts(ttsSrv.base, ""));
		assert.equal(v.ttsAvailable, true);
		assert.equal(v.sttAvailable, false);
		assert.equal(v.available, true);
		await assert.rejects(v.transcribe(Buffer.from("x"), "audio/webm"), (e: unknown) => e instanceof VoiceError && (e as Error).message === "Speech-to-text is not set up (the STT voice server address is empty).");
		assert.deepEqual(await v.speak("hi"), wavStub);
	} finally {
		await ttsSrv.close();
	}
});

test("transcribe sends multipart model, language and file, and returns trimmed text", async () => {
	const srv = await fakeServer((_req, body) => {
		const text = body.toString("latin1");
		assert.match(text, /name="model"\r\n\r\ncitrinet-asr/);
		assert.match(text, /name="language"\r\n\r\nen/);
		assert.match(text, /name="file"; filename="clip"/);
		assert.match(text, /Content-Type: audio\/webm/);
		return { body: JSON.stringify({ text: "  hello there  ", timing: {} }) };
	});
	try {
		const v = new VoiceClient(opts(srv.base, srv.base));
		const text = await v.transcribe(Buffer.from("fake-webm-bytes"), "audio/webm");
		assert.equal(text, "hello there");
		assert.equal(srv.seen[0].url, "/v1/audio/transcriptions");
		assert.equal(srv.seen[0].method, "POST");
	} finally {
		await srv.close();
	}
});

test("speak posts JSON to /v1/audio/speech and returns the WAV bytes", async () => {
	const srv = await fakeServer(() => ({ type: "audio/wav", body: wavStub }));
	try {
		const v = new VoiceClient(opts(srv.base, srv.base));
		const wav = await v.speak("  Hello.  ");
		assert.deepEqual(wav, wavStub);
		assert.equal(srv.seen[0].url, "/v1/audio/speech");
		assert.match(srv.seen[0].type, /application\/json/);
		const sent = JSON.parse(srv.seen[0].body.toString("utf8"));
		assert.equal(sent.model, "chatterbox-turbo");
		assert.equal(sent.input, "Hello.");
		assert.equal("voice" in sent, false, "chatterbox-turbo rejects a voice field (500)");
	} finally {
		await srv.close();
	}
});

test("server errors and empty results give clear messages", async () => {
	const bad = await fakeServer(() => ({ status: 500, body: '{"error":{"message":"boom"}}' }));
	const empty = await fakeServer(() => ({ body: "{}" }));
	const noAudio = await fakeServer(() => ({ type: "audio/wav", body: Buffer.alloc(0) }));
	try {
		await assert.rejects(new VoiceClient(opts(bad.base, bad.base)).speak("x"), /answered 500/);
		await assert.rejects(new VoiceClient(opts(empty.base, empty.base)).transcribe(Buffer.from("a"), "audio/webm"), /returned no text/);
		await assert.rejects(new VoiceClient(opts(noAudio.base, noAudio.base)).speak("x"), /returned no audio/);
	} finally {
		await Promise.all([bad.close(), empty.close(), noAudio.close()]);
	}
});

test("500 JSON error carries the upstream detail, preferring error.message over message and detail", async () => {
	const srv = await fakeServer(() => ({ status: 500, body: JSON.stringify({ error: { message: "model exploded" }, message: "outer", detail: "inner" }) }));
	const byMessage = await fakeServer(() => ({ status: 502, body: JSON.stringify({ message: "gateway gone", detail: "inner" }) }));
	const byDetail = await fakeServer(() => ({ status: 503, body: JSON.stringify({ detail: "still busy" }) }));
	try {
		await assert.rejects(new VoiceClient(opts(srv.base, srv.base)).speak("x"), /answered 500: model exploded/);
		await assert.rejects(new VoiceClient(opts(byMessage.base, byMessage.base)).speak("x"), /answered 502: gateway gone/);
		await assert.rejects(new VoiceClient(opts(byDetail.base, byDetail.base)).speak("x"), /answered 503: still busy/);
	} finally {
		await Promise.all([srv.close(), byMessage.close(), byDetail.close()]);
	}
});

test("500 long HTML body detail is truncated, de-marked-up and stripped of control chars", async () => {
	const body = "<html><body>oops\u0001\u0002 " + "x".repeat(500) + "</body></html>";
	const srv = await fakeServer(() => ({ status: 500, type: "text/html", body }));
	try {
		let message = "";
		await assert.rejects(new VoiceClient(opts(srv.base, srv.base)).speak("x"), (e: unknown) => {
			message = (e as Error).message;
			return e instanceof VoiceError;
		});
		const detail = message.replace("The speech server answered 500: ", "");
		assert.ok(detail.length <= 200, `detail truncated to 200 chars (got ${detail.length})`);
		assert.match(detail, /^oops x+$/);
		assert.doesNotMatch(message, /</, "no markup brackets reach the user");
		assert.doesNotMatch(message, /[\u0000-\u001f\u007f]/, "no control chars reach the user");
	} finally {
		await srv.close();
	}
});

test("500 with an empty body keeps the exact old message", async () => {
	const srv = await fakeServer(() => ({ status: 500, body: "" }));
	try {
		await assert.rejects(new VoiceClient(opts(srv.base, srv.base)).speak("x"), (e: unknown) => e instanceof VoiceError && (e as Error).message === "The speech server answered 500.");
	} finally {
		await srv.close();
	}
});

test("a 200 that is not RIFF/WAVE audio is refused, whatever the content type says", async () => {
	const json = await fakeServer(() => ({ type: "audio/wav", body: JSON.stringify({ not: "audio" }) }));
	const short = await fakeServer(() => ({ type: "audio/wav", body: Buffer.from("RIFF") }));
	const wrongMagic = await fakeServer(() => ({ type: "audio/wav", body: Buffer.from("RIFF0000XXXXfmt ", "ascii") }));
	try {
		await assert.rejects(new VoiceClient(opts(json.base, json.base)).speak("x"), /returned something that is not audio/);
		await assert.rejects(new VoiceClient(opts(short.base, short.base)).speak("x"), /returned something that is not audio/);
		await assert.rejects(new VoiceClient(opts(wrongMagic.base, wrongMagic.base)).speak("x"), /returned something that is not audio/);
	} finally {
		await Promise.all([json.close(), short.close(), wrongMagic.close()]);
	}
});

test("a timeout abort gets its own message, not the unreachable one", async () => {
	const fetchImpl = (async () => {
		const e = new Error("timed out");
		e.name = "TimeoutError";
		throw e;
	}) as typeof fetch;
	const v = new VoiceClient(opts("http://example.invalid/", "http://example.invalid/", { fetchImpl }));
	await assert.rejects(v.speak("x"), (e: unknown) => e instanceof VoiceError && (e as Error).message === "The speech server took too long to respond.");
});

test("500 JSON error as a string is used, an empty error.message falls back, and an array body keeps the exact generic message", async () => {
	const byString = await fakeServer(() => ({ status: 500, body: JSON.stringify({ error: "string detail" }) }));
	const byFallback = await fakeServer(() => ({ status: 500, body: JSON.stringify({ error: { message: "" }, message: "fallback" }) }));
	const byArray = await fakeServer(() => ({ status: 500, body: JSON.stringify(["string detail"]) }));
	try {
		await assert.rejects(new VoiceClient(opts(byString.base, byString.base)).speak("x"), /answered 500: string detail/);
		await assert.rejects(new VoiceClient(opts(byFallback.base, byFallback.base)).speak("x"), /answered 500: fallback/);
		await assert.rejects(new VoiceClient(opts(byArray.base, byArray.base)).speak("x"), (e: unknown) => e instanceof VoiceError && (e as Error).message === "The speech server answered 500.");
	} finally {
		await Promise.all([byString.close(), byFallback.close(), byArray.close()]);
	}
});

test("a transcribe timeout abort gets the took-too-long message even with a large client timeout", async () => {
	const fetchImpl = (async () => {
		throw timeoutError();
	}) as typeof fetch;
	const v = new VoiceClient(opts("http://example.invalid/", "http://example.invalid/", { fetchImpl, timeoutMs: 360_000 }));
	await assert.rejects(v.transcribe(Buffer.from("a"), "audio/webm"), (e: unknown) => e instanceof VoiceError && (e as Error).message === "The speech server took too long to respond.");
});

test("a timeout while reading the success body gets the took-too-long message (speak and transcribe)", async () => {
	const speakFetch = (async () =>
		({
			ok: true,
			status: 200,
			arrayBuffer: async () => {
				throw timeoutError();
			},
		}) as unknown as Response) as typeof fetch;
	const transcribeFetch = (async () =>
		({
			ok: true,
			status: 200,
			json: async () => {
				throw timeoutError();
			},
		}) as unknown as Response) as typeof fetch;
	const exact = (e: unknown) => e instanceof VoiceError && (e as Error).message === "The speech server took too long to respond.";
	await assert.rejects(new VoiceClient(opts("http://example.invalid/", "http://example.invalid/", { fetchImpl: speakFetch })).speak("x"), exact);
	await assert.rejects(new VoiceClient(opts("http://example.invalid/", "http://example.invalid/", { fetchImpl: transcribeFetch })).transcribe(Buffer.from("a"), "audio/webm"), exact);
});

test("unreachable server gives one clear message", async () => {
	const v = new VoiceClient(opts("http://127.0.0.1:1/", "http://127.0.0.1:1/", { timeoutMs: 2000 }));
	await assert.rejects(v.speak("x"), (e: unknown) => e instanceof VoiceError && (e as Error).message === "The speech server could not be reached.");
});

test("timeout aborts a slow server", async () => {
	const srv = await fakeServer(() => ({ body: "{}" }));
	srv.close();
	const slow = createServer(() => {});
	await new Promise<void>((r) => slow.listen(0, "127.0.0.1", () => r()));
	const port = (slow.address() as { port: number }).port;
	try {
		await assert.rejects(new VoiceClient(opts(`http://127.0.0.1:${port}/`, `http://127.0.0.1:${port}/`, { timeoutMs: 200 })).speak("x"), VoiceError);
	} finally {
		slow.closeAllConnections();
		await new Promise((r) => slow.close(r));
	}
});

test("size and length limits are enforced before any request", async () => {
	let calls = 0;
	const fetchImpl = (async () => {
		calls++;
		return new Response(wavStub);
	}) as typeof fetch;
	const v = new VoiceClient(opts("http://example.invalid/", "http://example.invalid/", { fetchImpl }));
	await assert.rejects(v.transcribe(Buffer.alloc(0), "audio/webm"), /recording is empty/);
	await assert.rejects(v.transcribe(Buffer.alloc(MAX_AUDIO_BYTES + 1), "audio/webm"), /too large/);
	await assert.rejects(v.speak("   "), /Nothing to read/);
	await assert.rejects(v.speak("a".repeat(MAX_SPEECH_CHARS + 1)), /too long to read aloud/);
	assert.equal(calls, 0);
});

test("an already-aborted external signal rejects as AbortError before any fetch (speak and transcribe)", async () => {
	let calls = 0;
	const fetchImpl = (async () => {
		calls++;
		return new Response(wavStub);
	}) as typeof fetch;
	const v = new VoiceClient(opts("http://example.invalid/", "http://example.invalid/", { fetchImpl }));
	const ac = new AbortController();
	ac.abort();
	const cancelled = (e: unknown) => e instanceof Error && e.name === "AbortError" && e.message === "The speech request was cancelled." && !(e instanceof VoiceError);
	await assert.rejects(v.speak("x", ac.signal), cancelled);
	await assert.rejects(v.transcribe(Buffer.from("a"), "audio/webm", "en", ac.signal), cancelled);
	assert.equal(calls, 0, "no provider call for a pre-aborted request");
});

test("aborting the external signal mid-fetch rejects as AbortError, not the timeout or unreachable message", async () => {
	const fetchImpl = (async (_url: unknown, init?: { signal?: AbortSignal | null }) => {
		await new Promise<never>((_resolve, reject) => {
			init?.signal?.addEventListener("abort", () => {
				const e = new Error("The operation was aborted.");
				e.name = "AbortError";
				reject(e);
			});
		});
		throw new Error("unreachable");
	}) as typeof fetch;
	const v = new VoiceClient(opts("http://example.invalid/", "http://example.invalid/", { fetchImpl }));
	const ac = new AbortController();
	const pending = v.speak("x", ac.signal);
	await new Promise((r) => setTimeout(r, 0));
	ac.abort();
	await assert.rejects(pending, (e: unknown) => e instanceof Error && e.name === "AbortError" && e.message === "The speech request was cancelled." && !(e instanceof VoiceError));
});

test("a timeout still gets its own message when an external signal is present but not aborted", async () => {
	const fetchImpl = (async () => {
		throw timeoutError();
	}) as typeof fetch;
	const v = new VoiceClient(opts("http://example.invalid/", "http://example.invalid/", { fetchImpl }));
	const ac = new AbortController();
	await assert.rejects(v.speak("x", ac.signal), (e: unknown) => e instanceof VoiceError && (e as Error).message === "The speech server took too long to respond.");
});

test("an abort while reading an error body maps to the cancelled AbortError, not the 500 message", async () => {
	const ac = new AbortController();
	const fetchImpl = (async () => {
		return {
			ok: false,
			status: 500,
			text: async () => {
				ac.abort();
				const e = new Error("The operation was aborted.");
				e.name = "AbortError";
				throw e;
			},
		} as unknown as Response;
	}) as typeof fetch;
	const v = new VoiceClient(opts("http://example.invalid/", "http://example.invalid/", { fetchImpl }));
	await assert.rejects(v.speak("hello", ac.signal), (e: unknown) => e instanceof Error && e.name === "AbortError" && e.message === "The speech request was cancelled." && !(e instanceof VoiceError));
});

test("a timeout while reading an error body maps to the took-too-long VoiceError", async () => {
	const fetchImpl = (async () => {
		return {
			ok: false,
			status: 500,
			text: async () => {
				throw timeoutError();
			},
		} as unknown as Response;
	}) as typeof fetch;
	const v = new VoiceClient(opts("http://example.invalid/", "http://example.invalid/", { fetchImpl }));
	await assert.rejects(v.speak("hello"), (e: unknown) => e instanceof VoiceError && (e as Error).message === "The speech server took too long to respond.");
});
test("speak: the default turbo model never sends a voice field, even with a cloned voice configured", async () => {
	const fake = await fakeServer(() => ({ type: "audio/wav", body: wavStub }));
	try {
		const v = new VoiceClient(opts(fake.base, fake.base, { ttsVoice: "default" }));
		await v.speak("Hello.");
		const sent = JSON.parse(fake.seen[0]!.body.toString("utf8")) as Record<string, unknown>;
		assert.equal(sent.model, "chatterbox-turbo");
		assert.equal("voice" in sent, false, "chatterbox-turbo rejects a voice field (500)");
	} finally { await fake.close(); }
});

test("speak: a non-turbo model with an enrolled voice sends voice: default", async () => {
	const fake = await fakeServer(() => ({ type: "audio/wav", body: wavStub }));
	try {
		const v = new VoiceClient(opts(fake.base, fake.base, { ttsModel: "chatterbox", ttsVoice: "default" }));
		await v.speak("Hello.");
		const sent = JSON.parse(fake.seen[0]!.body.toString("utf8")) as Record<string, unknown>;
		assert.equal(sent.model, "chatterbox");
		assert.equal(sent.voice, "default");
	} finally { await fake.close(); }
});

test("speak: a non-turbo model without an enrolled voice sends no voice field", async () => {
	const fake = await fakeServer(() => ({ type: "audio/wav", body: wavStub }));
	try {
		const v = new VoiceClient(opts(fake.base, fake.base, { ttsModel: "chatterbox" }));
		await v.speak("Hello.");
		const sent = JSON.parse(fake.seen[0]!.body.toString("utf8")) as Record<string, unknown>;
		assert.equal("voice" in sent, false);
	} finally { await fake.close(); }
});

test("enrollVoice posts the sample as multipart name+file to /voices; an empty sample is refused", async () => {
	const fake = await fakeServer(() => ({ type: "application/json", body: Buffer.from("{}") }));
	try {
		const v = new VoiceClient(opts(fake.base, fake.base, { ttsModel: "chatterbox", ttsVoice: "default" }));
		await v.enrollVoice(new Uint8Array([82, 73, 70, 70, 0, 0, 0, 0, 87, 65, 86, 69]), "sample.wav", "audio/wav");
		assert.equal(fake.seen[0]!.url, "/voices");
		assert.equal(fake.seen[0]!.method, "POST");
		assert.match(fake.seen[0]!.type, /multipart\/form-data/);
		const body = fake.seen[0]!.body.toString("latin1");
		assert.match(body, /name="name"\r\n\r\ndefault/);
		assert.match(body, /filename="sample\.wav"/);
		await assert.rejects(v.enrollVoice(new Uint8Array(0), "sample.wav"), (e: unknown) => e instanceof VoiceError && /empty/.test((e as Error).message));
	} finally { await fake.close(); }
});

test("speak: the turbo model name is matched case-insensitively for the voice field", async () => {
	const fake = await fakeServer(() => ({ type: "audio/wav", body: wavStub }));
	try {
		const v = new VoiceClient(opts(fake.base, fake.base, { ttsModel: "Chatterbox-Turbo", ttsVoice: "default" }));
		await v.speak("Hello.");
		const sent = JSON.parse(fake.seen[0]!.body.toString("utf8")) as Record<string, unknown>;
		assert.equal("voice" in sent, false, "a capitalised turbo name must not send the clone voice");
	} finally { await fake.close(); }
});

test("deregisterVoice deletes the named voice from /voices", async () => {
	const fake = await fakeServer(() => ({ type: "application/json", body: Buffer.from("{}") }));
	try {
		const v = new VoiceClient(opts(fake.base, fake.base, { ttsModel: "chatterbox", ttsVoice: "default" }));
		await v.deregisterVoice();
		assert.equal(fake.seen[0]!.method, "DELETE");
		assert.equal(fake.seen[0]!.url, "/voices/default");
	} finally { await fake.close(); }
});

