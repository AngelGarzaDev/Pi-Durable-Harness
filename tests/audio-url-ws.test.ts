// Voice server addresses set from the GUI (WS "audio-url"): saving good addresses turns each service on at once
// (TTS and STT may be different servers), clearing one turns only that one off, a bad address in either field is
// refused without changing anything, and a legacy AUDIO_URL-only install still serves both services. Uses the real
// app and fake audio.cpp servers.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket } from "ws";
import { freePort } from "./helpers/free-port.ts";

const TOKEN = "u".repeat(40);

type Fake = { server: Server; url: string; seen: { path: string; body: Buffer }[]; wav: string; text: string };

async function makeFake(wav: string, text: string): Promise<Fake> {
	const seen: Fake["seen"] = [];
	const server = createServer((req, res) => {
		const chunks: Buffer[] = [];
		req.on("data", (c) => chunks.push(c));
		req.on("end", () => {
			seen.push({ path: req.url ?? "", body: Buffer.concat(chunks) });
			if (req.url === "/voices") res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ok: true }));
			else if (req.url === "/v1/audio/speech") res.writeHead(200, { "content-type": "audio/wav" }).end(Buffer.from(wav));
			else if (req.url === "/v1/audio/transcriptions") res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ text }));
			else res.writeHead(404).end("{}");
		});
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
	const addr = server.address();
	return { server, url: `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`, seen, wav, text };
}

let ttsFake: Fake;
let sttFake: Fake;
let bothFake: Fake;

type App = { child: ChildProcess; ws: WebSocket; messages: Record<string, any>[]; voiceWs: WebSocket; voiceMessages: Record<string, any>[]; cookie: string; base: string };
let app: App;

async function startApp(port: number, audioEnv: { audioUrl?: string; ttsUrl?: string; sttUrl?: string; ttsEmotion?: string }): Promise<App> {
	const dir = mkdtempSync(join(tmpdir(), "pdw-audio-url-"));
	writeFileSync(join(dir, "key"), "sk-ant-test-not-real\n");
	writeFileSync(join(dir, "token"), TOKEN + "\n");
	writeFileSync(join(dir, "runner_token"), "r".repeat(48) + "\n");
	writeFileSync(join(dir, "master_key"), "ab".repeat(32) + "\n");
	const child = spawn(process.execPath, ["--import", "tsx", "src/server.ts"], {
		cwd: join(import.meta.dirname, ".."),
		env: {
			...process.env, HOST: "127.0.0.1", PORT: String(port), DATA_DIR: join(dir, "data"),
			ANTHROPIC_API_KEY_FILE: join(dir, "key"), APP_TOKEN_FILE: join(dir, "token"), RUNNER_TOKEN_FILE: join(dir, "runner_token"), MASTER_KEY_FILE: join(dir, "master_key"), RUNNER_URL: "http://127.0.0.1:9",
			AUDIO_URL: audioEnv.audioUrl ?? "", AUDIO_TTS_URL: audioEnv.ttsUrl ?? "", AUDIO_STT_URL: audioEnv.sttUrl ?? "", AUDIO_TTS_EMOTION: audioEnv.ttsEmotion ?? "",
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
	const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { cookie, origin: base } });
	await new Promise<void>((resolve, reject) => { ws.on("open", () => resolve()); ws.on("error", reject); });
	const messages: Record<string, any>[] = [];
	ws.on("message", (d) => messages.push(JSON.parse(String(d))));
	// Voice address changes are gated: unlock this socket first.
	ws.send(JSON.stringify({ type: "secrets-reauth", token: TOKEN }));
	await waitFor(messages, "secrets");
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

before(async () => {
	ttsFake = await makeFake("RIFF0000WAVEtts!", "wrong tts transcription");
	sttFake = await makeFake("RIFF0000WAVEwrong", "hello from stt");
	bothFake = await makeFake("RIFF0000WAVEboth", "hello from both");
	// All env defaults are off. The GUI turns each service on.
	app = await startApp(await freePort(), {});
});

after(() => { app?.voiceWs.close(); app?.ws.close(); app?.child.kill(); ttsFake?.server.close(); sttFake?.server.close(); bothFake?.server.close(); });

test("settings carry both voice addresses; both default to empty when no env address is set", async () => {
	const s = await waitFor(app.messages, "settings");
	assert.equal(s.ttsUrl, "");
	assert.equal(s.sttUrl, "");
	assert.equal(s.ttsEmotion, "", "no emotion tag is sent when none is saved or set in the env");
	assert.equal("audioUrl" in s, false, "the legacy single address is no longer sent");
});

test("saving good addresses from the GUI turns both services on and the settings reply shows both", async () => {
	app.ws.send(JSON.stringify({ type: "audio-url", ttsUrl: ttsFake.url + "/", sttUrl: sttFake.url }));
	const s = await waitFor(app.messages, "settings");
	assert.equal(s.ttsUrl, ttsFake.url);
	assert.equal(s.sttUrl, sttFake.url);
	assert.equal("audioUrl" in s, false);
	const v = await waitFor(app.messages, "voice");
	assert.equal(v.available, true);
	assert.equal(v.ttsAvailable, true);
	assert.equal(v.sttAvailable, true);
});

test("voice.tts reaches the TTS server only", async () => {
	ttsFake.seen.length = 0;
	sttFake.seen.length = 0;
	app.voiceWs.send(JSON.stringify({ type: "voice.tts", turnId: 1, chatId: null, text: "Hello." }));
	const a = await waitFor(app.voiceMessages, "voice-audio");
	assert.equal(Buffer.from(a.audio, "base64").toString(), ttsFake.wav);
	assert.deepEqual(ttsFake.seen.map((x) => x.path), ["/v1/audio/speech"]);
	assert.equal(sttFake.seen.length, 0);
});

test("voice.stt reaches the STT server only", async () => {
	ttsFake.seen.length = 0;
	sttFake.seen.length = 0;
	const clip = Buffer.from("fake-webm-bytes");
	app.voiceWs.send(JSON.stringify({ type: "voice.stt", turnId: 2, chatId: null, audio: clip.toString("base64"), mime: "audio/webm" }));
	const r = await waitFor(app.voiceMessages, "voice-text");
	assert.equal(r.text, sttFake.text);
	assert.deepEqual(sttFake.seen.map((x) => x.path), ["/v1/audio/transcriptions"]);
	assert.ok(sttFake.seen[0]!.body.includes(clip), "the clip bytes are in the upload");
	assert.equal(ttsFake.seen.length, 0);
});

test("one bad field is refused and the previously effective addresses are unchanged", async () => {
	// The TTS field here is a different valid address: if it were saved before STT was validated,
	// TTS would be rerouted to the STT server, so the routing checks below catch a partial save.
	app.ws.send(JSON.stringify({ type: "audio-url", ttsUrl: sttFake.url, sttUrl: "ftp://nope:21" }));
	assert.match((await waitFor(app.messages, "result")).error, /must be http or https/);
	app.ws.send(JSON.stringify({ type: "audio-url", ttsUrl: "ftp://nope:21", sttUrl: ttsFake.url }));
	assert.match((await waitFor(app.messages, "result")).error, /must be http or https/);
	app.ws.send(JSON.stringify({ type: "voice-status" }));
	const v = await waitFor(app.messages, "voice");
	assert.equal(v.available, true);
	assert.equal(v.ttsAvailable, true);
	assert.equal(v.sttAvailable, true);
	ttsFake.seen.length = 0;
	sttFake.seen.length = 0;
	app.voiceWs.send(JSON.stringify({ type: "voice.tts", turnId: 3, chatId: null, text: "Hello." }));
	assert.equal(Buffer.from((await waitFor(app.voiceMessages, "voice-audio")).audio, "base64").toString(), ttsFake.wav);
	app.voiceWs.send(JSON.stringify({ type: "voice.stt", turnId: 4, chatId: null, audio: Buffer.from("fake-webm-bytes").toString("base64"), mime: "audio/webm" }));
	assert.equal((await waitFor(app.voiceMessages, "voice-text")).text, sttFake.text);
	assert.deepEqual(ttsFake.seen.map((x) => x.path), ["/v1/audio/speech"], "TTS still goes to the original TTS server");
	assert.deepEqual(sttFake.seen.map((x) => x.path), ["/v1/audio/transcriptions"], "STT still goes to the original STT server");
});

test("clearing one address leaves the other service working with correct flags", async () => {
	app.ws.send(JSON.stringify({ type: "audio-url", ttsUrl: "", sttUrl: sttFake.url }));
	const s = await waitFor(app.messages, "settings");
	assert.equal(s.ttsUrl, "");
	assert.equal(s.sttUrl, sttFake.url);
	const v = await waitFor(app.messages, "voice");
	assert.equal(v.available, true);
	assert.equal(v.ttsAvailable, false);
	assert.equal(v.sttAvailable, true);
	app.voiceWs.send(JSON.stringify({ type: "voice.stt", turnId: 5, chatId: null, audio: Buffer.from("fake-webm-bytes").toString("base64"), mime: "audio/webm" }));
	assert.equal((await waitFor(app.voiceMessages, "voice-text")).text, sttFake.text);
	app.voiceWs.send(JSON.stringify({ type: "voice.tts", turnId: 6, chatId: null, text: "Hi" }));
	assert.equal((await waitFor(app.voiceMessages, "result")).error, "Text-to-speech is not set up (the TTS voice server address is empty).");
});

test("a legacy AUDIO_URL-only app still serves both services from the one address", async () => {
	const legacy = await startApp(await freePort(), { audioUrl: bothFake.url });
	try {
		const s = await waitFor(legacy.messages, "settings");
		assert.equal(s.ttsUrl, bothFake.url);
		assert.equal(s.sttUrl, bothFake.url);
		assert.equal("audioUrl" in s, false);
		legacy.ws.send(JSON.stringify({ type: "voice-status" }));
		const v = await waitFor(legacy.messages, "voice");
		assert.equal(v.available, true);
		assert.equal(v.ttsAvailable, true);
		assert.equal(v.sttAvailable, true);
		bothFake.seen.length = 0;
		legacy.voiceWs.send(JSON.stringify({ type: "voice.tts", turnId: 1, chatId: null, text: "Hello." }));
		assert.equal(Buffer.from((await waitFor(legacy.voiceMessages, "voice-audio")).audio, "base64").toString(), bothFake.wav);
		legacy.voiceWs.send(JSON.stringify({ type: "voice.stt", turnId: 2, chatId: null, audio: Buffer.from("fake-webm-bytes").toString("base64"), mime: "audio/webm" }));
		assert.equal((await waitFor(legacy.voiceMessages, "voice-text")).text, bothFake.text);
		assert.deepEqual(bothFake.seen.map((x) => x.path), ["/v1/audio/speech", "/v1/audio/transcriptions"]);
	} finally {
		legacy.voiceWs.close();
		legacy.ws.close();
		legacy.child.kill();
	}
});

test("an AUDIO_TTS_EMOTION env default is carried in settings until a style is saved", async () => {
	const emotionApp = await startApp(await freePort(), { ttsEmotion: "angry" });
	try {
		const s = await waitFor(emotionApp.messages, "settings");
		assert.equal(s.ttsEmotion, "angry");
	} finally {
		emotionApp.voiceWs.close();
		emotionApp.ws.close();
		emotionApp.child.kill();
	}
});

test("saving a valid emotion persists it (settings echoes it) and a URL-only save preserves it", async () => {
	// The previous tests left TTS cleared and STT on; saving here turns both back on with a tag.
	app.ws.send(JSON.stringify({ type: "audio-url", ttsUrl: ttsFake.url, sttUrl: sttFake.url, ttsEmotion: "happy" }));
	const s = await waitFor(app.messages, "settings");
	assert.equal(s.ttsUrl, ttsFake.url);
	assert.equal(s.sttUrl, sttFake.url);
	assert.equal(s.ttsEmotion, "happy");
	const v = await waitFor(app.messages, "voice");
	assert.equal(v.ttsAvailable, true);
	// An older client saving only the addresses (no ttsEmotion) keeps the saved tag.
	app.ws.send(JSON.stringify({ type: "audio-url", ttsUrl: ttsFake.url, sttUrl: sttFake.url }));
	const s2 = await waitFor(app.messages, "settings");
	assert.equal(s2.ttsEmotion, "happy", "an absent ttsEmotion preserves the saved emotion");
	await waitFor(app.messages, "voice");
});

test("an invalid emotion is refused and neither the addresses nor the saved emotion change", async () => {
	// The addresses here would reroute TTS to the STT server if saved before the tag was validated.
	app.ws.send(JSON.stringify({ type: "audio-url", ttsUrl: sttFake.url, sttUrl: sttFake.url, ttsEmotion: "bogus" }));
	assert.match((await waitFor(app.messages, "result")).error, /voice style/);
	ttsFake.seen.length = 0;
	sttFake.seen.length = 0;
	app.voiceWs.send(JSON.stringify({ type: "voice.tts", turnId: 7, chatId: null, text: "[happy] Hello." }));
	assert.equal(Buffer.from((await waitFor(app.voiceMessages, "voice-audio")).audio, "base64").toString(), ttsFake.wav, "TTS still goes to the original TTS server: the bad save changed nothing");
	assert.deepEqual(ttsFake.seen.map((x) => x.path), ["/v1/audio/speech"]);
	assert.equal(JSON.parse(ttsFake.seen[0]!.body.toString()).input, "[happy] Hello.", "the tag rides inside the speech text, untouched, on the canonical voice.tts shape");
	assert.equal(sttFake.seen.length, 0);
	// A following URL-only save echoes the still-saved tag (a saved "bogus" would resolve to "").
	app.ws.send(JSON.stringify({ type: "audio-url", ttsUrl: ttsFake.url, sttUrl: sttFake.url }));
	const s = await waitFor(app.messages, "settings");
	assert.equal(s.ttsEmotion, "happy", "the invalid tag was not saved over the good one");
	await waitFor(app.messages, "voice");
	// Saving the empty style turns the tag off explicitly.
	app.ws.send(JSON.stringify({ type: "audio-url", ttsUrl: ttsFake.url, sttUrl: sttFake.url, ttsEmotion: "" }));
	const s2 = await waitFor(app.messages, "settings");
	assert.equal(s2.ttsEmotion, "");
	assert.equal(s2.ttsUrl, ttsFake.url, "saving the emotion does not wipe the saved addresses");
	await waitFor(app.messages, "voice");
});

test("clearing both addresses turns voice off with the per-service errors", async () => {
	app.ws.send(JSON.stringify({ type: "audio-url", ttsUrl: "", sttUrl: "" }));
	const s = await waitFor(app.messages, "settings");
	assert.equal(s.ttsUrl, "");
	assert.equal(s.sttUrl, "");
	const v = await waitFor(app.messages, "voice");
	assert.equal(v.available, false);
	assert.equal(v.ttsAvailable, false);
	assert.equal(v.sttAvailable, false);
	app.voiceWs.send(JSON.stringify({ type: "voice.tts", turnId: 8, chatId: null, text: "Hi" }));
	assert.equal((await waitFor(app.voiceMessages, "result")).error, "Text-to-speech is not set up (the TTS voice server address is empty).");
	app.voiceWs.send(JSON.stringify({ type: "voice.stt", turnId: 9, chatId: null, audio: Buffer.from("fake-webm-bytes").toString("base64"), mime: "audio/webm" }));
	assert.equal((await waitFor(app.voiceMessages, "result")).error, "Speech-to-text is not set up (the STT voice server address is empty).");
});
test("voice cloning: the original-chatterbox model enrols an uploaded sample and speech sends voice: default", async () => {
	ttsFake.seen.length = 0;
	app.ws.send(JSON.stringify({ type: "audio-url", ttsUrl: ttsFake.url + "/", sttUrl: sttFake.url, ttsModel: "chatterbox" }));
	assert.equal((await waitFor(app.messages, "settings")).ttsModel, "chatterbox");
	await waitFor(app.messages, "voice");
	const wavBytes = Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WAVEfmt ")]);
	const res = await fetch(`${app.base}/voice-sample`, { method: "POST", headers: { cookie: app.cookie, "x-file-name": encodeURIComponent("sample.wav") }, body: wavBytes });
	const data = (await res.json()) as Record<string, any>;
	assert.equal(res.status, 200, JSON.stringify(data));
	assert.equal(data.ok, true, JSON.stringify(data));
	assert.equal(data.enrolled, true, JSON.stringify(data));
	const enrol = ttsFake.seen.find((x) => x.path === "/voices");
	assert.ok(enrol, "the sample was enrolled on the TTS server");
	const enrolText = enrol!.body.toString("latin1");
	assert.match(enrolText, /name="name"\r\n\r\ndefault/);
	assert.match(enrolText, /filename="sample\.wav"/);
	ttsFake.seen.length = 0;
	app.voiceWs.send(JSON.stringify({ type: "voice.tts", turnId: 91, chatId: null, text: "Hello clone." }));
	const a = await waitFor(app.voiceMessages, "voice-audio");
	assert.equal(Buffer.from(a.audio, "base64").toString(), ttsFake.wav);
	const speech = ttsFake.seen.find((x) => x.path === "/v1/audio/speech");
	assert.ok(speech, "speech reached the TTS server");
	const sent = JSON.parse(speech!.body.toString("utf8")) as Record<string, unknown>;
	assert.equal(sent.model, "chatterbox");
	assert.equal(sent.voice, "default");
	assert.equal(sent.input, "Hello clone.");
	app.ws.send(JSON.stringify({ type: "audio-url", ttsUrl: ttsFake.url + "/", sttUrl: sttFake.url, ttsModel: "chatterbox" }));
	const s2 = await waitFor(app.messages, "settings");
	assert.equal(s2.hasTtsVoiceSample, true);
	assert.equal(s2.ttsVoiceSample?.enrolled, true);
	assert.equal(s2.ttsVoiceSample?.fileName, "sample.wav");
	await waitFor(app.messages, "voice");
});

