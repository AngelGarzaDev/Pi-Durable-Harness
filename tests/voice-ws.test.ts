// Voice over the WebSocket (V2): status, speech to text and text to speech through the real app server, with a fake
// audio.cpp HTTP server. Also checks that voice is off (and says so) when AUDIO_URL is empty.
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
const seen: { path: string; body: Buffer; type: string }[] = [];
let fake: Server;
let fakeUrl = "";
let fakeStatus = 200;
let fakeStatusBody = "{}";
// Minimal valid WAV stub: "RIFF" at 0-3 and "WAVE" at 8-11, as src/voice.ts speak() now requires.
const fakeWav = "RIFF0000WAVEfmt ";

const fakeBase = (): Promise<void> => new Promise((resolve) => {
	fake = createServer((req, res) => {
		const chunks: Buffer[] = [];
		req.on("data", (c) => chunks.push(c));
		req.on("end", () => {
			const body = Buffer.concat(chunks);
			seen.push({ path: req.url ?? "", body, type: String(req.headers["content-type"] ?? "") });
			if (fakeStatus !== 200) { res.writeHead(fakeStatus).end(fakeStatusBody); return; }
			if (req.url === "/v1/audio/transcriptions") res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ text: "  hello there  " }));
			else if (req.url === "/v1/audio/speech") res.writeHead(200, { "content-type": "audio/wav" }).end(Buffer.from(fakeWav));
			else res.writeHead(404).end("{}");
		});
	});
	fake.listen(0, "127.0.0.1", () => {
		const addr = fake.address();
		fakeUrl = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
		resolve();
	});
});

async function startApp(port: number, audioUrl: string): Promise<{ child: ChildProcess; ws: WebSocket; messages: Record<string, any>[] }> {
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
			AUDIO_URL: audioUrl,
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
	return { child, ws, messages };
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

let on: { child: ChildProcess; ws: WebSocket; messages: Record<string, any>[] };
let off: { child: ChildProcess; ws: WebSocket; messages: Record<string, any>[] };

before(async () => {
	await fakeBase();
	on = await startApp(await freePort(), fakeUrl);
	off = await startApp(await freePort(), "");
});

after(() => {
	on?.ws.close(); on?.child.kill(); off?.ws.close(); off?.child.kill(); fake?.close();
});

test("voice-status reports available when AUDIO_URL is set", async () => {
	on.ws.send(JSON.stringify({ type: "voice-status" }));
	const r = await waitFor(on.messages, "voice");
	assert.equal(r.available, true);
	assert.equal(typeof r.maxSpeechChars, "number");
});

test("voice-stt sends the clip to the speech server and returns trimmed text", async () => {
	seen.length = 0;
	const clip = Buffer.from("fake-webm-bytes");
	on.ws.send(JSON.stringify({ type: "voice-stt", audio: clip.toString("base64"), mime: "audio/webm" }));
	const r = await waitFor(on.messages, "voice-text");
	assert.equal(r.text, "hello there");
	const call = seen.find((s) => s.path === "/v1/audio/transcriptions");
	assert.ok(call, "transcription request reached the server");
	assert.match(call!.type, /multipart\/form-data/);
	assert.ok(call!.body.includes(clip), "the clip bytes are in the upload");
	assert.ok(call!.body.includes("citrinet-asr"), "STT model name is sent");
});

test("voice-tts returns the WAV from the speech server as base64", async () => {
	seen.length = 0;
	on.ws.send(JSON.stringify({ type: "voice-tts", text: "Hello." }));
	const r = await waitFor(on.messages, "voice-audio");
	assert.equal(r.mime, "audio/wav");
	assert.equal(Buffer.from(r.audio, "base64").toString(), fakeWav);
	const call = seen.find((s) => s.path === "/v1/audio/speech");
	assert.equal(JSON.parse(call!.body.toString()).input, "Hello.");
});

test("a failing speech server gives a clear message", async () => {
	fakeStatus = 500;
	try {
		on.ws.send(JSON.stringify({ type: "voice-tts", text: "Hi" }));
		const r = await waitFor(on.messages, "error");
		assert.equal(r.message, "The speech server answered 500.");
	} finally {
		fakeStatus = 200;
	}
});

test("a failing speech server with JSON detail surfaces that detail", async () => {
	fakeStatus = 500;
	fakeStatusBody = JSON.stringify({ error: { message: "model exploded" } });
	try {
		on.ws.send(JSON.stringify({ type: "voice-tts", text: "Hi" }));
		const r = await waitFor(on.messages, "error");
		assert.equal(r.message, "The speech server answered 500: model exploded");
	} finally {
		fakeStatus = 200;
		fakeStatusBody = "{}";
	}
});

test("oversized or missing audio is refused before any request", async () => {
	seen.length = 0;
	on.ws.send(JSON.stringify({ type: "voice-stt", audio: "A".repeat(14.5 * 1024 * 1024) }));
	const r = await waitFor(on.messages, "error");
	assert.equal(r.message, "The recording is too large.");
	on.ws.send(JSON.stringify({ type: "voice-stt", audio: 42 }));
	const bad = await waitFor(on.messages, "error");
	assert.equal(bad.message, "No recording was sent.");
	assert.equal(seen.length, 0);
});

test("with AUDIO_URL empty, voice is off and says so", async () => {
	off.ws.send(JSON.stringify({ type: "voice-status" }));
	assert.equal((await waitFor(off.messages, "voice")).available, false);
	off.ws.send(JSON.stringify({ type: "voice-tts", text: "Hi" }));
	assert.equal((await waitFor(off.messages, "error")).message, "Voice is not set up (AUDIO_URL is empty).");
});
