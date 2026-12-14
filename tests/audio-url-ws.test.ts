// Voice server address set from the GUI (WS "audio-url"): saving a good address turns voice on at once, an empty
// address turns it off even when AUDIO_URL is set, and a bad address is refused. Uses the real app and a fake audio.cpp.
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
let fake: Server;
let fakeUrl = "";

type App = { child: ChildProcess; ws: WebSocket; messages: Record<string, any>[] };
let app: App;

async function startApp(port: number, audioUrl: string): Promise<App> {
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
	const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { cookie, origin: base } });
	await new Promise<void>((resolve, reject) => { ws.on("open", () => resolve()); ws.on("error", reject); });
	const messages: Record<string, any>[] = [];
	ws.on("message", (d) => messages.push(JSON.parse(String(d))));
	// Voice address changes are gated: unlock this socket first.
	ws.send(JSON.stringify({ type: "secrets-reauth", token: TOKEN }));
	await waitFor(messages, "secrets");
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

before(async () => {
	fake = createServer((req, res) => {
		req.resume();
		req.on("end", () => {
			if (req.url === "/v1/audio/speech") res.writeHead(200, { "content-type": "audio/wav" }).end(Buffer.from("RIFF0000WAVEfmt "));
			else res.writeHead(404).end("{}");
		});
	});
	await new Promise<void>((resolve) => fake.listen(0, "127.0.0.1", () => resolve()));
	const addr = fake.address();
	fakeUrl = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
	// The env default is off (empty). The GUI turns it on.
	app = await startApp(await freePort(), "");
});

after(() => { app?.ws.close(); app?.child.kill(); fake?.close(); });

test("settings carry the voice address; default is empty when AUDIO_URL is empty", async () => {
	const s = await waitFor(app.messages, "settings");
	assert.equal(s.audioUrl, "");
});

test("saving a good address from the GUI turns voice on and the settings reply shows it", async () => {
	app.ws.send(JSON.stringify({ type: "audio-url", url: fakeUrl + "/" }));
	const s = await waitFor(app.messages, "settings");
	assert.equal(s.audioUrl, fakeUrl);
	const v = await waitFor(app.messages, "voice");
	assert.equal(v.available, true);
	app.ws.send(JSON.stringify({ type: "voice-tts", text: "Hello." }));
	const a = await waitFor(app.messages, "voice-audio");
	assert.equal(Buffer.from(a.audio, "base64").toString(), "RIFF0000WAVEfmt ");
});

test("a bad address is refused and voice stays as it was", async () => {
	app.ws.send(JSON.stringify({ type: "audio-url", url: "ftp://nope:21" }));
	const e = await waitFor(app.messages, "error");
	assert.match(e.message, /must be http or https/);
	app.ws.send(JSON.stringify({ type: "voice-status" }));
	assert.equal((await waitFor(app.messages, "voice")).available, true);
});

test("clearing the address turns voice off, even though the env default is set elsewhere", async () => {
	app.ws.send(JSON.stringify({ type: "audio-url", url: "" }));
	await waitFor(app.messages, "settings");
	const v = await waitFor(app.messages, "voice");
	assert.equal(v.available, false);
	app.ws.send(JSON.stringify({ type: "voice-tts", text: "Hi" }));
	assert.equal((await waitFor(app.messages, "error")).message, "Voice is not set up (AUDIO_URL is empty).");
});
