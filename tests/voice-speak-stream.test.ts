// speakStream + parseWavPcm (PLAN S1a): PCM streaming forward, WAV answers parsed by
// RIFF chunks (extra chunks + pad bytes), format verification, abort mapping. Fake fetch.
import { test } from "node:test";
import assert from "node:assert/strict";
import { VoiceClient, VoiceError, parseWavPcm } from "../src/integrations/voice.ts";

function pcmBytes(samples: number): Uint8Array {
	const out = new Uint8Array(samples * 2);
	for (let i = 0; i < samples; i++) {
		out[i * 2] = i & 0xff;
		out[i * 2 + 1] = (i >> 8) & 0xff;
	}
	return out;
}

function chunk(id: string, payload: Uint8Array): Uint8Array {
	const out = new Uint8Array(8 + payload.length + (payload.length % 2));
	out.set(Uint8Array.from(id, (c) => c.charCodeAt(0)), 0);
	new DataView(out.buffer).setUint32(4, payload.length, true);
	out.set(payload, 8);
	return out;
}

function wav(pcm: Uint8Array, opts: { sampleRate?: number; channels?: number; bits?: number; extraChunks?: boolean } = {}): Uint8Array {
	const fmt = new Uint8Array(16);
	const dv = new DataView(fmt.buffer);
	dv.setUint16(0, 1, true); // PCM
	dv.setUint16(2, opts.channels ?? 1, true);
	dv.setUint32(4, opts.sampleRate ?? 24000, true);
	dv.setUint32(8, 48000, true); // byte rate
	dv.setUint16(12, 2, true); // block align
	dv.setUint16(14, opts.bits ?? 16, true);
	const parts: Uint8Array[] = [chunk("fmt ", fmt)];
	if (opts.extraChunks) {
		parts.push(chunk("JUNK", new Uint8Array([1, 2, 3]))); // odd size: pad byte follows
		parts.push(chunk("LIST", new Uint8Array([9, 9, 9, 9, 9])));
	}
	parts.push(chunk("data", pcm));
	const bodyLen = parts.reduce((n, p) => n + p.length, 0);
	const out = new Uint8Array(12 + bodyLen);
	out.set(Uint8Array.from("RIFF", (c) => c.charCodeAt(0)), 0);
	new DataView(out.buffer).setUint32(4, 4 + bodyLen, true);
	out.set(Uint8Array.from("WAVE", (c) => c.charCodeAt(0)), 8);
	let off = 12;
	for (const p of parts) {
		out.set(p, off);
		off += p.length;
	}
	return out;
}

function clientWith(fetchImpl: typeof fetch, overrides: { ttsModel?: string; ttsVoice?: string } = {}): { client: VoiceClient; bodies: string[] } {
	const bodies: string[] = [];
	const client = new VoiceClient({
		ttsBaseUrl: "http://tts.example",
		sttBaseUrl: "",
		sttModel: "stt",
		ttsModel: overrides.ttsModel ?? "tts-model",
		...(overrides.ttsVoice !== undefined ? { ttsVoice: overrides.ttsVoice } : {}),
		fetchImpl: (async (input: unknown, init?: RequestInit) => {
			bodies.push(String(init?.body ?? ""));
			return fetchImpl(input as string, init);
		}) as typeof fetch,
	});
	return { client, bodies };
}

function streamResponse(chunks: Uint8Array[], contentType: string): Response {
	const stream = new ReadableStream<Uint8Array>({
		start(controller) {
			for (const c of chunks) controller.enqueue(c);
			controller.close();
		},
	});
	return new Response(stream, { headers: { "content-type": contentType } });
}

test("speakStream: WAV answer with extra RIFF chunks yields exact PCM and asks for pcm stream", async () => {
	const pcm = pcmBytes(500);
	const { client, bodies } = clientWith(async () => streamResponse([wav(pcm, { extraChunks: true })], "audio/wav"));
	const got: Uint8Array[] = [];
	const res = await client.speakStream("Hello there.", (b) => got.push(b));
	assert.deepEqual(Buffer.concat(got.map((b) => Buffer.from(b))), Buffer.from(pcm));
	assert.equal(res.samples, 500);
	const sent = JSON.parse(bodies[0] ?? "{}") as Record<string, unknown>;
	assert.equal(sent.response_format, "pcm");
	assert.equal(sent.stream, true);
	assert.equal(sent.input, "Hello there.");
});

test("speakStream: turbo sends no voice field even with a cloned voice; a clone model sends voice: default", async () => {
	const turbo = clientWith(async () => streamResponse([wav(pcmBytes(4))], "audio/wav"), { ttsModel: "chatterbox-turbo", ttsVoice: "default" });
	await turbo.client.speakStream("Hello there.", () => {});
	const turboSent = JSON.parse(turbo.bodies[0] ?? "{}") as Record<string, unknown>;
	assert.equal(turboSent.response_format, "pcm");
	assert.equal("voice" in turboSent, false, "chatterbox-turbo rejects a voice field (500)");
	const clone = clientWith(async () => streamResponse([wav(pcmBytes(4))], "audio/wav"), { ttsModel: "chatterbox", ttsVoice: "default" });
	await clone.client.speakStream("Hello there.", () => {});
	const cloneSent = JSON.parse(clone.bodies[0] ?? "{}") as Record<string, unknown>;
	assert.equal(cloneSent.model, "chatterbox");
	assert.equal(cloneSent.voice, "default");
});

test("speakStream: PCM answer is forwarded chunk by chunk", async () => {
	const pcm = pcmBytes(300);
	const { client } = clientWith(async () => streamResponse([pcm.subarray(0, 200), pcm.subarray(200)], "audio/L16; rate=24000"));
	const got: Uint8Array[] = [];
	const res = await client.speakStream("Streaming please.", (b) => got.push(new Uint8Array(b)));
	assert.deepEqual(Buffer.concat(got.map((b) => Buffer.from(b))), Buffer.from(pcm));
	assert.equal(res.samples, 300);
});

test("speakStream: wrong sample rate WAV is rejected", async () => {
	const { client } = clientWith(async () => streamResponse([wav(pcmBytes(10), { sampleRate: 22050 })], "audio/wav"));
	await assert.rejects(client.speakStream("Hi.", () => {}), (e: unknown) => e instanceof VoiceError && /unexpected format/.test(e.message));
});

test("speakStream: WAV with an empty data chunk yields the no-audio error", async () => {
	const junk = wav(new Uint8Array(0), { extraChunks: true });
	const { client } = clientWith(async () => streamResponse([junk], "audio/wav"));
	await assert.rejects(client.speakStream("Hi.", () => {}), (e: unknown) => e instanceof VoiceError && /no audio/.test(e.message));
});

test("speakStream: empty text fails before any fetch; pre-aborted signal maps to AbortError", async () => {
	let calls = 0;
	const { client } = clientWith(async () => {
		calls++;
		return streamResponse([pcmBytes(4)], "audio/L16");
	});
	await assert.rejects(client.speakStream("  ", () => {}), /Nothing to read/);
	const ac = new AbortController();
	ac.abort();
	await assert.rejects(client.speakStream("Hi.", () => {}, ac.signal), (e: unknown) => e instanceof Error && e.name === "AbortError");
	assert.equal(calls, 0);
});

test("parseWavPcm: odd trailing data byte dropped; non-WAV rejected", () => {
	const pcm = pcmBytes(7);
	const withOdd = new Uint8Array([...pcm, 0xaa]);
	assert.deepEqual(parseWavPcm(wav(withOdd, { extraChunks: true })), pcm);
	assert.throws(() => parseWavPcm(new Uint8Array([1, 2, 3])), /not audio/);
	const stereo = wav(pcmBytes(4), { channels: 2 });
	assert.throws(() => parseWavPcm(stereo), /unexpected format/);
});

test("speakStream: abort mid-body cancels the reader and rejects AbortError promptly", async () => {
	const stream = new ReadableStream<Uint8Array>({
		start(controller) { controller.enqueue(pcmBytes(100)); },
	});
	const { client } = clientWith(async () => new Response(stream, { headers: { "content-type": "audio/L16" } }));
	const ac = new AbortController();
	let first = true;
	const pending = client.speakStream("Streaming please.", () => { if (first) { first = false; ac.abort(); } }, ac.signal);
	const outcome = await Promise.race([
		pending.then(() => "resolved" as const, (e: unknown) => e),
		new Promise<string>((res) => setTimeout(() => res("hung"), 3000)),
	]);
	assert.ok(outcome instanceof Error && outcome.name === "AbortError", `expected AbortError, got ${String(outcome)}`);
});

test("speakStream: a throwing onPcm rejects with that error and cancels the reader", async () => {
	let cancelled = false;
	const stream = new ReadableStream<Uint8Array>({
		start(controller) { controller.enqueue(pcmBytes(100)); controller.enqueue(pcmBytes(100)); },
		cancel() { cancelled = true; },
	});
	const { client } = clientWith(async () => new Response(stream, { headers: { "content-type": "audio/L16" } }));
	await assert.rejects(client.speakStream("Streaming please.", () => { throw new Error("consumer boom"); }), /consumer boom/);
	await new Promise((r) => setTimeout(r, 20));
	assert.equal(cancelled, true);
});
