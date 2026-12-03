// VoiceClient (V1): request shapes for audio.cpp STT and TTS, limits, and error texts. A real local HTTP server
// stands in for audio.cpp, so the multipart body is parsed by a real server. Nothing here contacts the LAN server.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type IncomingMessage } from "node:http";
import { VoiceClient, VoiceError, MAX_AUDIO_BYTES, MAX_SPEECH_CHARS } from "../src/voice.ts";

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

const opts = (base: string, extra: object = {}) => ({ baseUrl: base, sttModel: "citrinet-asr", ttsModel: "chatterbox-turbo", ...extra });

test("empty AUDIO_URL: voice is off and every call says so", async () => {
	const v = new VoiceClient(opts(""));
	assert.equal(v.available, false);
	await assert.rejects(v.speak("hi"), (e: unknown) => e instanceof VoiceError && /not set up/.test((e as Error).message));
	await assert.rejects(v.transcribe(Buffer.from("x"), "audio/webm"), VoiceError);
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
		const v = new VoiceClient(opts(srv.base));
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
		const v = new VoiceClient(opts(srv.base));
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
		await assert.rejects(new VoiceClient(opts(bad.base)).speak("x"), /answered 500/);
		await assert.rejects(new VoiceClient(opts(empty.base)).transcribe(Buffer.from("a"), "audio/webm"), /returned no text/);
		await assert.rejects(new VoiceClient(opts(noAudio.base)).speak("x"), /returned no audio/);
	} finally {
		await Promise.all([bad.close(), empty.close(), noAudio.close()]);
	}
});

test("unreachable server gives one clear message", async () => {
	const v = new VoiceClient(opts("http://127.0.0.1:1/", { timeoutMs: 2000 }));
	await assert.rejects(v.speak("x"), (e: unknown) => e instanceof VoiceError && (e as Error).message === "The speech server could not be reached.");
});

test("timeout aborts a slow server", async () => {
	const srv = await fakeServer(() => ({ body: "{}" }));
	srv.close();
	const slow = createServer(() => {});
	await new Promise<void>((r) => slow.listen(0, "127.0.0.1", () => r()));
	const port = (slow.address() as { port: number }).port;
	try {
		await assert.rejects(new VoiceClient(opts(`http://127.0.0.1:${port}/`, { timeoutMs: 200 })).speak("x"), VoiceError);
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
	const v = new VoiceClient(opts("http://example.invalid/", { fetchImpl }));
	await assert.rejects(v.transcribe(Buffer.alloc(0), "audio/webm"), /recording is empty/);
	await assert.rejects(v.transcribe(Buffer.alloc(MAX_AUDIO_BYTES + 1), "audio/webm"), /too large/);
	await assert.rejects(v.speak("   "), /Nothing to read/);
	await assert.rejects(v.speak("a".repeat(MAX_SPEECH_CHARS + 1)), /too long to read aloud/);
	assert.equal(calls, 0);
});
