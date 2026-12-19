// Voice over the WebSocket (V2): status, speech to text and text to speech through the real app server, with fake
// audio.cpp HTTP servers. The main app uses separate AUDIO_TTS_URL/AUDIO_STT_URL servers (routing is asserted per
// service); a legacy AUDIO_URL-only app still serves both from the one address, and with every address empty voice
// is off (and says so, per service).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket } from "ws";
import { freePort } from "./helpers/free-port.ts";

const TOKEN = "w".repeat(40);

type Fake = { server: Server; url: string; seen: { path: string; body: Buffer; type: string }[]; wav: string; text: string; status: number; statusBody: string; delayMs: number };

async function makeFake(wav: string, text: string): Promise<Fake> {
	const fake: Fake = { server: undefined as unknown as Server, url: "", seen: [], wav, text, status: 200, statusBody: "{}", delayMs: 0 };
	fake.server = createServer((req, res) => {
		const chunks: Buffer[] = [];
		req.on("data", (c) => chunks.push(c));
		req.on("end", () => {
			const respond = () => {
				fake.seen.push({ path: req.url ?? "", body: Buffer.concat(chunks), type: String(req.headers["content-type"] ?? "") });
				if (fake.status !== 200) { res.writeHead(fake.status).end(fake.statusBody); return; }
				if (req.url === "/v1/audio/transcriptions") res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ text }));
				else if (req.url === "/v1/audio/speech") res.writeHead(200, { "content-type": "audio/wav" }).end(Buffer.from(wav));
				else if (req.url === "/v1/turn") res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ done: true, probability: 0.9 }));
			else res.writeHead(404).end("{}");
			};
			// delayMs simulates a hung speech server (Bug A regression test); unref so a pending
			// delayed reply never keeps the test process alive after teardown.
			if (fake.delayMs > 0) { const t = setTimeout(() => { if (!res.destroyed) respond(); }, fake.delayMs); t.unref(); } else respond();
		});
	});
	await new Promise<void>((resolve) => {
		fake.server.listen(0, "127.0.0.1", () => {
			const addr = fake.server.address();
			fake.url = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
			resolve();
		});
	});
	return fake;
}

let ttsFake: Fake;
let sttFake: Fake;
let bothFake: Fake;
let turnFake: Fake;
// Minimal valid WAV stub: "RIFF" at 0-3 and "WAVE" at 8-11, as src/integrations/voice.ts speak() now requires.
const fakeWav = "RIFF0000WAVEfmt ";

async function startApp(port: number, audioEnv: { audioUrl?: string; ttsUrl?: string; sttUrl?: string; turnUrl?: string }): Promise<{ child: ChildProcess; ws: WebSocket; messages: Record<string, any>[]; voiceWs: WebSocket; voiceMessages: Record<string, any>[]; cookie: string; base: string }> {
	const dir = mkdtempSync(join(tmpdir(), "pdw-voice-ws-"));
	writeFileSync(join(dir, "key"), "sk-ant-test-not-real\n");
	writeFileSync(join(dir, "token"), TOKEN + "\n");
	writeFileSync(join(dir, "runner_token"), "r".repeat(48) + "\n");
	writeFileSync(join(dir, "master_key"), "ab".repeat(32) + "\n");
	const child = spawn(process.execPath, ["--import", "tsx", "src/server.ts"], {
		cwd: join(import.meta.dirname, ".."),
		env: {
			...process.env, HOST: "127.0.0.1", PORT: String(port), DATA_DIR: join(dir, "data"),
			ANTHROPIC_API_KEY_FILE: join(dir, "key"), APP_TOKEN_FILE: join(dir, "token"), RUNNER_TOKEN_FILE: join(dir, "runner_token"), MASTER_KEY_FILE: join(dir, "master_key"), RUNNER_URL: "http://127.0.0.1:9",
			AUDIO_URL: audioEnv.audioUrl ?? "", AUDIO_TTS_URL: audioEnv.ttsUrl ?? "", AUDIO_STT_URL: audioEnv.sttUrl ?? "", TURN_SERVICE_URL: audioEnv.turnUrl ?? "",
		},
		stdio: ["ignore", "pipe", "pipe"],
	});
	await new Promise<void>((resolve, reject) => {
		let out = "";
		child.stdout!.on("data", (d) => { out += d; if (out.includes("listening")) resolve(); });
		child.stderr!.on("data", (d) => { out += d; });
		child.on("exit", () => reject(new Error("server exited: " + out)));
	});
	const base = `http://127.0.0.1:${port}`;
	const r = await fetch(`${base}/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: TOKEN }), redirect: "manual" });
	const cookie = (r.headers.get("set-cookie") ?? "").split(";")[0];
	assert.ok(cookie, "login cookie");
	const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { cookie, origin: base } });
	await new Promise<void>((resolve, reject) => { ws.on("open", () => resolve()); ws.on("error", reject); });
	const messages: Record<string, any>[] = [];
	ws.on("message", (d) => messages.push(JSON.parse(String(d))));
	const voiceWs = new WebSocket(`ws://127.0.0.1:${port}/ws/voice`, { headers: { cookie, origin: base } });
	await new Promise<void>((resolve, reject) => { voiceWs.on("open", () => resolve()); voiceWs.on("error", reject); });
	const voiceMessages: Record<string, any>[] = [];
	voiceWs.on("message", (d) => voiceMessages.push(JSON.parse(String(d))));
	return { child, ws, messages, voiceWs, voiceMessages, cookie, base };
}

// Waits for the next reply of the given type (buffered replies are removed as they are read).
async function waitFor(messages: Record<string, any>[], type: string): Promise<Record<string, any>> {
	const end = Date.now() + 10_000;
	while (Date.now() < end) {
		const i = messages.findIndex((m) => m.type === type);
		if (i >= 0) return messages.splice(i, 1)[0] as Record<string, any>;
		await new Promise((r) => setTimeout(r, 20));
	}
	throw new Error("no " + type);
}

type App = { child: ChildProcess; ws: WebSocket; messages: Record<string, any>[]; voiceWs: WebSocket; voiceMessages: Record<string, any>[]; cookie: string; base: string };
let split: App;
let legacy: App;
let off: App;

before(async () => {
	ttsFake = await makeFake("RIFF0000WAVEtts!", "wrong tts transcription");
	sttFake = await makeFake("RIFF0000WAVEwrong", "  hello there  ");
	bothFake = await makeFake(fakeWav, "hello there");
	turnFake = await makeFake(fakeWav, "unused");
	split = await startApp(await freePort(), { ttsUrl: ttsFake.url, sttUrl: sttFake.url, turnUrl: turnFake.url });
	legacy = await startApp(await freePort(), { audioUrl: bothFake.url });
	off = await startApp(await freePort(), {});
});

after(() => {
	split?.voiceWs.close(); split?.ws.close(); split?.child.kill(); legacy?.voiceWs.close(); legacy?.ws.close(); legacy?.child.kill(); off?.voiceWs.close(); off?.ws.close(); off?.child.kill();
	ttsFake?.server.closeAllConnections?.(); sttFake?.server.closeAllConnections?.(); bothFake?.server.closeAllConnections?.(); turnFake?.server.closeAllConnections?.();
	ttsFake?.server.close(); sttFake?.server.close(); bothFake?.server.close(); turnFake?.server.close();
});

test("voice-status reports both services available when AUDIO_TTS_URL/AUDIO_STT_URL are set", async () => {
	split.ws.send(JSON.stringify({ type: "voice-status" }));
	const r = await waitFor(split.messages, "voice");
	assert.equal(r.available, true);
	assert.equal(r.ttsAvailable, true);
	assert.equal(r.sttAvailable, true);
	assert.equal(typeof r.maxSpeechChars, "number");
});

test("voice.stt sends the clip to the STT server only and returns trimmed text", async () => {
	ttsFake.seen.length = 0;
	sttFake.seen.length = 0;
	const clip = Buffer.from("fake-webm-bytes");
	split.voiceWs.send(JSON.stringify({ type: "voice.stt", turnId: 1, chatId: null, audio: clip.toString("base64"), mime: "audio/webm" }));
	const r = await waitFor(split.voiceMessages, "voice-text");
	assert.equal(r.text, "hello there");
	assert.equal(ttsFake.seen.length, 0, "transcription must not reach the TTS server");
	const call = sttFake.seen.find((s) => s.path === "/v1/audio/transcriptions");
	assert.ok(call, "transcription request reached the STT server");
	assert.match(call!.type, /multipart\/form-data/);
	assert.ok(call!.body.includes(clip), "the clip bytes are in the upload");
	assert.ok(call!.body.includes("citrinet-asr"), "STT model name is sent");
});

test("voice.tts returns the WAV from the TTS server only, as base64", async () => {
	ttsFake.seen.length = 0;
	sttFake.seen.length = 0;
	split.voiceWs.send(JSON.stringify({ type: "voice.tts", turnId: 2, chatId: null, text: "Hello." }));
	const r = await waitFor(split.voiceMessages, "voice-audio");
	assert.equal(r.mime, "audio/wav");
	assert.equal(Buffer.from(r.audio, "base64").toString(), ttsFake.wav);
	assert.equal(sttFake.seen.length, 0, "speech must not reach the STT server");
	const call = ttsFake.seen.find((s) => s.path === "/v1/audio/speech");
	assert.ok(call, "speech request reached the TTS server");
	assert.equal(JSON.parse(call!.body.toString()).input, "Hello.");
});

test("a failing speech server gives a clear message", async () => {
	ttsFake.status = 500;
	ttsFake.statusBody = "{}";
	try {
		split.voiceWs.send(JSON.stringify({ type: "voice.tts", turnId: 3, chatId: null, text: "Hi" }));
		const r = await waitFor(split.voiceMessages, "result");
		assert.equal(r.error, "The speech server answered 500.");
	} finally {
		ttsFake.status = 200;
	}
});

test("a failing speech server with JSON detail surfaces that detail", async () => {
	ttsFake.status = 500;
	ttsFake.statusBody = JSON.stringify({ error: { message: "model exploded" } });
	try {
		split.voiceWs.send(JSON.stringify({ type: "voice.tts", turnId: 4, chatId: null, text: "Hi" }));
		const r = await waitFor(split.voiceMessages, "result");
		assert.equal(r.error, "The speech server answered 500: model exploded");
	} finally {
		ttsFake.status = 200;
		ttsFake.statusBody = "{}";
	}
});

test("oversized or missing audio is refused before any request", async () => {
	ttsFake.seen.length = 0;
	sttFake.seen.length = 0;
	split.voiceWs.send(JSON.stringify({ type: "voice.stt", turnId: 5, chatId: null, audio: "A".repeat(14.5 * 1024 * 1024) }));
	const r = await waitFor(split.voiceMessages, "result");
	assert.equal(r.error, "The recording is too large.");
	split.voiceWs.send(JSON.stringify({ type: "voice.stt", turnId: 6, chatId: null, audio: 42 }));
	const bad = await waitFor(split.voiceMessages, "result");
	assert.equal(bad.error, "No recording was sent.");
	assert.equal(ttsFake.seen.length, 0);
	assert.equal(sttFake.seen.length, 0);
});

test("a legacy AUDIO_URL-only app still serves both services from the one address", async () => {
	legacy.ws.send(JSON.stringify({ type: "voice-status" }));
	const v = await waitFor(legacy.messages, "voice");
	assert.equal(v.available, true);
	assert.equal(v.ttsAvailable, true);
	assert.equal(v.sttAvailable, true);
	bothFake.seen.length = 0;
	legacy.voiceWs.send(JSON.stringify({ type: "voice.tts", turnId: 1, chatId: null, text: "Hello." }));
	assert.equal(Buffer.from((await waitFor(legacy.voiceMessages, "voice-audio")).audio, "base64").toString(), fakeWav);
	legacy.voiceWs.send(JSON.stringify({ type: "voice.stt", turnId: 2, chatId: null, audio: Buffer.from("fake-webm-bytes").toString("base64"), mime: "audio/webm" }));
	assert.equal((await waitFor(legacy.voiceMessages, "voice-text")).text, "hello there");
	assert.deepEqual(bothFake.seen.map((s) => s.path), ["/v1/audio/speech", "/v1/audio/transcriptions"]);
});

test("with every voice address empty, voice is off and each service says so", async () => {
	off.ws.send(JSON.stringify({ type: "voice-status" }));
	const v = await waitFor(off.messages, "voice");
	assert.equal(v.available, false);
	assert.equal(v.ttsAvailable, false);
	assert.equal(v.sttAvailable, false);
	off.voiceWs.send(JSON.stringify({ type: "voice.tts", turnId: 1, chatId: null, text: "Hi" }));
	assert.equal((await waitFor(off.voiceMessages, "result")).error, "Text-to-speech is not set up (the TTS voice server address is empty).");
	off.voiceWs.send(JSON.stringify({ type: "voice.stt", turnId: 2, chatId: null, audio: Buffer.from("fake-webm-bytes").toString("base64"), mime: "audio/webm" }));
	assert.equal((await waitFor(off.voiceMessages, "result")).error, "Speech-to-text is not set up (the STT voice server address is empty).");
});

// The voice socket must refuse the same handshakes the main socket refuses (V0-2 acceptance):
// a refused handshake errors before it ever opens.
async function voiceHandshakeRefused(headers: Record<string, string>): Promise<boolean> {
	return await new Promise<boolean>((resolve) => {
		const s = new WebSocket(`ws${split.base.slice(4)}/ws/voice`, { headers });
		const timer = setTimeout(() => { try { s.close(); } catch { /* already gone */ } resolve(false); }, 5000);
		timer.unref();
		s.on("open", () => { clearTimeout(timer); s.close(); resolve(false); });
		s.on("error", () => { clearTimeout(timer); resolve(true); });
	});
}

test("the voice socket refuses a handshake without the login cookie", async () => {
	assert.equal(await voiceHandshakeRefused({ origin: split.base }), true, "no cookie must be refused");
});

test("the voice socket refuses a handshake from a foreign origin", async () => {
	assert.equal(await voiceHandshakeRefused({ cookie: split.cookie, origin: "http://127.0.0.1:9" }), true, "foreign origin must be refused");
});

test("a hung speech server does not block the main socket (Bug A)", async () => {
	sttFake.delayMs = 60_000;
	try {
		const clip = Buffer.from("fake-webm-bytes");
		split.voiceWs.send(JSON.stringify({ type: "voice.stt", turnId: 900, chatId: null, audio: clip.toString("base64"), mime: "audio/webm" }));
		await new Promise((r) => setTimeout(r, 300));
		const started = Date.now();
		split.ws.send(JSON.stringify({ type: "voice-status" }));
		const v = await waitFor(split.messages, "voice");
		assert.equal(v.available, true);
		assert.ok(Date.now() - started < 5000, "main socket answered while the voice STT request was still pending");
		assert.equal(split.voiceMessages.some((m) => m.type === "voice-text"), false, "the hung STT has not answered yet");
	} finally {
		sttFake.delayMs = 0;
	}
});

test("a binary turn ending in silence closes with the final transcript (T1)", async () => {
	const turnId = 901;
	sttFake.seen.length = 0;
	turnFake.seen.length = 0;
	const frame = (payload: Buffer) => {
		const b = Buffer.alloc(5 + payload.length);
		b[0] = 1;
		b.writeUInt32LE(turnId, 1);
		payload.copy(b, 5);
		return b;
	};
	split.voiceWs.send(JSON.stringify({ type: "turn.start", turnId, chatId: null }));
	split.voiceWs.send(frame(Buffer.alloc(64000, 7)));
	split.voiceWs.send(frame(Buffer.alloc(32000, 9)));
	split.voiceWs.send(JSON.stringify({ type: "turn.end", turnId, chatId: null, reason: "silence" }));
	const fin = await waitFor(split.voiceMessages, "transcript.final");
	assert.deepEqual(
		{ type: fin.type, turnId: fin.turnId, chatId: fin.chatId, text: fin.text },
		{ type: "transcript.final", turnId, chatId: null, text: "hello there" },
	);
	const closed = await waitFor(split.voiceMessages, "turn.closed");
	assert.deepEqual(
		{ type: closed.type, turnId: closed.turnId, chatId: closed.chatId },
		{ type: "turn.closed", turnId, chatId: null },
	);
	assert.deepEqual(turnFake.seen.map((x) => x.path), ["/v1/turn"], "the silence verdict came from the turn service");
	assert.ok(sttFake.seen.filter((x) => x.path === "/v1/audio/transcriptions").length >= 1, "audio was transcribed");
});
