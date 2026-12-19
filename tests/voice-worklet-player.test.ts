// S1b gapless reply playback: PlayerCore (prime/ramp/reports/underrun/pause/clear),
// the fake-port worklet processor, the page-side sink controller, and the player
// driven through the socket hooks (kind-2 frames + reply.end) with a fake sink.
// The <audio> element path is covered as the init-failure fallback.
import { test } from "node:test";
import assert from "node:assert/strict";
import { PlayerCore, createWorkletSink } from "../public/voice/player-worklet.js";
import { createPlayer, wavToPcm16 } from "../public/voice/player.js";
import { createVoiceSocket, buildVoiceBinaryFrame } from "../public/voice/socket.js";

function setGlobal(name: string, value: unknown): void {
	Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
}

async function tick(): Promise<void> {
	await Promise.resolve();
	await new Promise((r) => setTimeout(r, 0));
	await Promise.resolve();
}

function tone(n: number, v: number): Int16Array {
	return new Int16Array(n).fill(v);
}

function seqPcm(n: number, offset: number): Int16Array {
	return Int16Array.from({ length: n }, (_v, i) => ((i * 7 + offset) % 3000) - 1500);
}

function concatPcm(parts: Int16Array[]): Int16Array {
	const total = parts.reduce((a, p) => a + p.length, 0);
	const out = new Int16Array(total);
	let o = 0;
	for (const p of parts) { out.set(p, o); o += p.length; }
	return out;
}

function wavBytes(flat: Int16Array, channels: number, rate: number): Uint8Array {
	const frames = Math.floor(flat.length / channels);
	const dataBytes = frames * channels * 2;
	const buf = new Uint8Array(44 + dataBytes);
	const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
	const put = (o: number, s: string): void => { for (let i = 0; i < s.length; i++) buf[o + i] = s.charCodeAt(i); };
	put(0, "RIFF"); dv.setUint32(4, 36 + dataBytes, true); put(8, "WAVE"); put(12, "fmt ");
	dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, channels, true);
	dv.setUint32(24, rate, true); dv.setUint32(28, rate * channels * 2, true); dv.setUint16(32, channels * 2, true); dv.setUint16(34, 16, true);
	put(36, "data"); dv.setUint32(40, dataBytes, true);
	for (let i = 0; i < flat.length; i++) dv.setInt16(44 + i * 2, flat[i], true);
	return buf;
}

function floatWav(samples: number[]): Uint8Array {
	const buf = new Uint8Array(44 + samples.length * 4);
	const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
	const put = (o: number, s: string): void => { for (let i = 0; i < s.length; i++) buf[o + i] = s.charCodeAt(i); };
	put(0, "RIFF"); dv.setUint32(4, 36 + samples.length * 4, true); put(8, "WAVE"); put(12, "fmt ");
	dv.setUint32(16, 16, true); dv.setUint16(20, 3, true); dv.setUint16(22, 1, true);
	dv.setUint32(24, 24000, true); dv.setUint32(28, 96000, true); dv.setUint16(32, 4, true); dv.setUint16(34, 32, true);
	put(36, "data"); dv.setUint32(40, samples.length * 4, true);
	samples.forEach((v, i) => dv.setFloat32(44 + i * 4, v, true));
	return buf;
}

function int24Wav(values: number[]): Uint8Array {
	const buf = new Uint8Array(44 + values.length * 3);
	const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
	const put = (o: number, s: string): void => { for (let i = 0; i < s.length; i++) buf[o + i] = s.charCodeAt(i); };
	put(0, "RIFF"); dv.setUint32(4, 36 + values.length * 3, true); put(8, "WAVE"); put(12, "fmt ");
	dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
	dv.setUint32(24, 24000, true); dv.setUint32(28, 72000, true); dv.setUint16(32, 3, true); dv.setUint16(34, 24, true);
	put(36, "data"); dv.setUint32(40, values.length * 3, true);
	values.forEach((v, i) => { const x = v * 256; buf[44 + i * 3] = x & 255; buf[45 + i * 3] = (x >> 8) & 255; buf[46 + i * 3] = (x >> 16) & 255; });
	return buf;
}

function b64(bytes: Uint8Array): string {
	return Buffer.from(bytes).toString("base64");
}

test("PlayerCore stays silent until 100ms is buffered, reports cumulative played, underrun is not counted", () => {
	const core = new PlayerCore();
	const out = new Float32Array(128);
	core.apply({ type: "push", samples: tone(2399, 20000) });
	for (let i = 0; i < 30; i++) {
		assert.equal(core.processInto(out), null);
		assert.ok(out.every((v) => v === 0), "unprimed output is silence");
	}
	assert.equal(core.played, 0);
	core.apply({ type: "push", samples: tone(1, 20000) });
	core.apply({ type: "push", samples: tone(21600, 20000) });
	const reports: number[] = [];
	for (let i = 0; i < 400 && core.played < 24000; i++) {
		const r = core.processInto(out);
		if (r) { assert.equal(r.type, "played"); reports.push(r.samples); }
	}
	assert.equal(core.played, 24000);
	assert.equal(reports.length, 10, "nine 100ms reports plus the final drain report (review F1)");
	assert.ok(reports[0] >= 2400 && reports[0] <= 2527, "first report at the 100ms crossing");
	for (let i = 1; i < reports.length - 1; i++) {
		assert.ok(reports[i] > reports[i - 1], "reports are cumulative and increasing");
		assert.ok(reports[i] - reports[i - 1] >= 2400 && reports[i] - reports[i - 1] <= 2528, "cadence reports land every 100ms of played audio");
	}
	assert.equal(reports[reports.length - 1], 24000, "final drain report carries the exact played total");
	for (let i = 0; i < 10; i++) core.processInto(out);
	assert.ok(out.every((v) => v === 0), "underrun outputs silence");
	assert.equal(core.played, 24000, "underrun silence does not count as played");
});

test("PlayerCore ramps gain over 15ms and converts Int16 extremes", () => {
	const core = new PlayerCore();
	core.push(tone(4800, 32767));
	const blocks: Float32Array[] = [];
	for (let i = 0; i < 4; i++) { const o = new Float32Array(128); core.processInto(o); blocks.push(o); }
	assert.ok(Math.max(...blocks[0]) > 0, "first block is audible");
	assert.ok(Math.max(...blocks[0]) <= 128 / 360 + 0.001, "first block is still ramping up");
	assert.ok(Math.max(...blocks[3]) > 0.999, "gain reaches full level after the 360-sample ramp");
	const neg = new PlayerCore();
	neg.push(tone(4800, -32768));
	let last = new Float32Array(128);
	for (let i = 0; i < 4; i++) { const o = new Float32Array(128); neg.processInto(o); last = o; }
	assert.ok(Math.min(...last) < -0.999, "negative full scale converts to -1");
});

test("PlayerCore pause fades out counting played then stops consuming; clear resets counters and gain", () => {
	const core = new PlayerCore();
	const out = new Float32Array(128);
	core.push(tone(9600, 20000));
	for (let i = 0; i < 10; i++) core.processInto(out);
	assert.equal(core.played, 1280);
	core.apply({ type: "pause" });
	for (let i = 0; i < 3; i++) core.processInto(out);
	assert.equal(core.played, 1641, "pause ramp-down consumes and counts the 15ms fade (360 steps plus one zero-gain residue sample, D5)");
	for (let i = 0; i < 7; i++) { core.processInto(out); assert.ok(out.every((v) => v === 0), "fully faded pause blocks are silent"); }
	assert.equal(core.played, 1641, "once faded, paused blocks consume nothing");
	core.apply({ type: "resume" });
	for (let i = 0; i < 5; i++) core.processInto(out);
	assert.equal(core.played, 2281);
	core.apply({ type: "clear" });
	assert.equal(core.gain, 0, "clear resets gain so the next prime ramps up (review F4)");
	assert.equal(core.played, 0);
	assert.equal(core.buffered, 0);
	assert.equal(core.primed, false);
	core.push(tone(100, 20000));
	for (let i = 0; i < 3; i++) core.processInto(out);
	assert.equal(core.played, 0, "after clear a small push does not play until primed again");
	core.apply(null as unknown as { type: string });
	core.apply({ type: "bogus" });
	core.apply({ type: "push" } as { type: string; samples?: Int16Array });
	assert.equal(core.buffered, 100, "malformed messages are ignored");
});

test("fake-port worklet processor fills every channel and posts played reports", async () => {
	const posted: unknown[] = [];
	class StubProcessor {
		port: { onmessage: ((e: { data: unknown }) => void) | null; postMessage: (m: unknown) => void };
		constructor() {
			this.port = { onmessage: null, postMessage: (m: unknown) => { posted.push(m); } };
		}
	}
	let registeredName = "";
	let RegisteredCls: unknown = null;
	setGlobal("registerProcessor", (name: string, cls: unknown) => { registeredName = name; RegisteredCls = cls; });
	setGlobal("AudioWorkletProcessor", StubProcessor);
	const url = new URL("../public/voice/player-worklet.js?fake-processor=1", import.meta.url);
	const mod = (await import(url.href)) as { PlayerCore: typeof PlayerCore };
	setGlobal("registerProcessor", undefined);
	setGlobal("AudioWorkletProcessor", undefined);
	assert.equal(typeof mod.PlayerCore, "function");
	assert.equal(registeredName, "pdw-player");
	assert.equal(typeof RegisteredCls, "function");
	const proc = new (RegisteredCls as new () => { port: { onmessage: ((e: { data: unknown }) => void) | null }; process: (i: unknown, o: unknown) => boolean })();
	assert.equal(typeof proc.port.onmessage, "function");
	proc.port.onmessage?.({ data: { type: "push", samples: tone(24000, 20000) } });
	const a = new Float32Array(128);
	const b = new Float32Array(128);
	let ret = false;
	for (let i = 0; i < 200; i++) ret = proc.process([], [[a, b]]);
	assert.equal(ret, true, "processor keeps returning true");
	assert.deepEqual(Array.from(b), Array.from(a), "every output channel carries the mono signal");
	assert.ok(posted.length >= 1);
	for (const m of posted) { assert.equal((m as { type: string }).type, "played"); assert.equal(typeof (m as { samples: unknown }).samples, "number"); }
	const first = (posted[0] as { samples: number }).samples;
	assert.ok(first >= 2400 && first <= 2527);
});

test("createWorkletSink wires context, node and port with the fixed message protocol", async () => {
	class FakeNode {
		static instance: FakeNode | null = null;
		name: string;
		opts: { numberOfOutputs?: number; outputChannelCount?: number[] };
		messages: unknown[] = [];
		connectedTo: unknown = null;
		disconnected = false;
		port: { postMessage: (m: unknown) => void; onmessage: ((e: { data: { played?: unknown } }) => void) | null };
		constructor(_ctx: unknown, name: string, opts: { numberOfOutputs?: number; outputChannelCount?: number[] }) {
			this.name = name;
			this.opts = opts;
			this.port = { postMessage: (m: unknown) => { this.messages.push(m); }, onmessage: null };
			FakeNode.instance = this;
		}
		connect(dest: unknown): void { this.connectedTo = dest; }
		disconnect(): void { this.disconnected = true; }
	}
	setGlobal("AudioWorkletNode", FakeNode);
	const played: number[] = [];
	let fakeCtx: { addedUrl: string | null; destination: { id: string }; state: string; resumeCalls: number; closed: boolean; audioWorklet: { addModule: (u: string) => Promise<void> }; resume: () => Promise<void>; close: () => Promise<void> };
	fakeCtx = {
		addedUrl: null,
		destination: { id: "dest" },
		state: "suspended",
		resumeCalls: 0,
		closed: false,
		audioWorklet: { addModule: async (u: string) => { fakeCtx.addedUrl = u; } },
		resume: async () => { fakeCtx.resumeCalls++; fakeCtx.state = "running"; },
		close: async () => { fakeCtx.closed = true; },
	};
	const sink = await createWorkletSink({
		audioContextFactory: () => fakeCtx,
		onPlayed: (p: number) => { played.push(p); },
		workletUrl: "fake://player-worklet.js",
	} as never);
	const node = FakeNode.instance;
	assert.ok(node);
	assert.equal(fakeCtx.addedUrl, "fake://player-worklet.js");
	assert.equal(node.name, "pdw-player");
	assert.equal(node.opts.numberOfOutputs, 1);
	assert.deepEqual(node.opts.outputChannelCount, [1]);
	assert.equal(node.connectedTo, fakeCtx.destination);
	sink.push(new Int16Array([1, -2, 3]));
	sink.clear();
	sink.pause();
	sink.resume();
	assert.deepEqual(node.messages, [
		{ type: "push", samples: new Int16Array([1, -2, 3]) },
		{ type: "clear" },
		{ type: "pause" },
		{ type: "resume" },
	]);
	node.port.onmessage?.({ data: { type: "played", samples: 2400 } });
	node.port.onmessage?.({ data: { played: "x" } });
	node.port.onmessage?.({ data: {} });
	assert.deepEqual(played, [2400]);
	await sink.resumeCtx();
	assert.equal(fakeCtx.resumeCalls, 1);
	await sink.dispose();
	assert.equal(node.disconnected, true);
	assert.equal(fakeCtx.closed, true);
	setGlobal("AudioWorkletNode", undefined);
});

test("createWorkletSink rejects a context that cannot run at 24 kHz", async () => {
	let added = false;
	const ctx48000 = { sampleRate: 48000, destination: {}, state: "running", audioWorklet: { addModule: async () => { added = true; } }, resume: async () => {}, close: async () => {} };
	await assert.rejects(createWorkletSink({ audioContextFactory: () => ctx48000 } as never));
	assert.equal(added, false, "rejected before loading the worklet module");
});

test("wavToPcm16 decodes mono 24kHz, downmixes stereo and resamples other rates", () => {
	const mono = seqPcm(4800, 0);
	assert.deepEqual(wavToPcm16(wavBytes(mono, 1, 24000)), mono);
	const stereo = new Int16Array([1000, 3000, -1000, -3000, 32767, 32767]);
	assert.deepEqual(wavToPcm16(wavBytes(stereo, 2, 24000)), new Int16Array([2000, -2000, 32767]));
	const low = wavToPcm16(wavBytes(tone(16000, 5000), 1, 16000));
	assert.equal(low.length, 24000, "16kHz input resamples to one second at 24kHz");
	assert.ok(Math.abs(low[12000] - 5000) <= 1);
	assert.deepEqual(wavToPcm16(floatWav([0, 0.5, -0.25, 1])), new Int16Array([0, 16384, -8192, 32767]), "float32 WAV decodes to PCM16");
	assert.deepEqual(wavToPcm16(int24Wav([0, 16384, -16384, 32767])), new Int16Array([0, 16384, -16384, 32767]), "24-bit WAV decodes to PCM16");
	assert.throws(() => wavToPcm16(new Uint8Array([1, 2, 3])));
});

type Harness = ReturnType<typeof makeHarness>;

function makeHarness(opts: { chunkChars?: number; makeWorkletSink?: unknown } = {}) {
	setGlobal("document", { addEventListener: () => {} });
	const sends: string[] = [];
	const msgs: string[] = [];
	const rec = { pushes: [] as Int16Array[], clears: 0, pauses: 0, resumes: 0 };
	let onPlayedCb: ((n: number) => void) | null = null;
	const fakeSink = {
		ctx: { state: "running" },
		push(samples: Int16Array): void { rec.pushes.push(Int16Array.from(samples)); },
		clear(): void { rec.clears++; },
		pause(): void { rec.pauses++; },
		resume(): void { rec.resumes++; },
		resumeCtx: async (): Promise<void> => {},
		emitPlayed(n: number): void { if (onPlayedCb) onPlayedCb(n); },
	};
	const defaultFactory = async (factoryDeps: { onPlayed: (n: number) => void }) => { onPlayedCb = factoryDeps.onPlayed; return fakeSink; };
	const appState = {
		ttsGen: 0, ttsTimer: null as unknown, ttsPending: false, ttsLate: false, pendingText: null as string | null, pendingSpeechTag: "", retiredTtsGen: null as number | null,
		deadSpeechChunks: null as number | null, speechSeqGen: 0, speechSeqState: null as unknown, pendingBlockedPlay: null as unknown, convoGen: 0, convoOn: false, convoPhase: "",
		replyEl: null as { paused: boolean } | null, audioEl: null as unknown, audioUrl: null as string | null, silentUrl: null as string | null, playSeq: 0,
		ws: { readyState: 1 }, current: {} as Record<string, unknown>, cachedSpeech: null as unknown, cachedSpeechKey: "", gestureResumeArmed: false,
	};
	const counts = { firstSound: 0, advance: 0, settle: 0, exit: 0, textPlayed: [] as number[] };
	const player = createPlayer({
		appState,
		sendVoiceTts: (t: string) => { sends.push(t); },
		markFirstSoundPlayed: () => { counts.firstSound++; },
		setVoiceMsg: (t: string) => { msgs.push(t); },
		advanceConversation: () => { counts.advance++; },
		settleConversation: () => { counts.settle++; return false; },
		exitConversation: () => { counts.exit++; },
		refreshConvoBtn: () => {},
		SPEAK_TIMEOUT_MS: 390000,
		SPEECH_CHUNK_CHARS: opts.chunkChars ?? 1000,
		SPEECH_CACHE_MAX_CHUNKS: 100,
		SPEECH_CACHE_MAX_BYTES: 10000000,
		makeWorkletSink: (opts.makeWorkletSink ?? defaultFactory) as never,
		sendReplyTextPlayed: (turnId: number) => { counts.textPlayed.push(turnId); },
	} as never);
	return { player, appState, sends, msgs, rec, fakeSink, counts };
}

function cleanup(h: Harness): void {
	h.player.finishVoiceWait();
}

test("player plays a landed chunk through the worklet sink, then replays cached PCM with no new send", async () => {
	const h = makeHarness();
	const samples = seqPcm(4800, 0);
	assert.equal(h.player.speakText("Hello there."), true);
	assert.equal(h.sends.length, 1);
	h.player.handleSpeechAudio(b64(wavBytes(samples, 1, 24000)));
	await tick();
	assert.equal(h.rec.clears, 1);
	assert.equal(h.rec.pushes.length, 1);
	assert.deepEqual(h.rec.pushes[0], samples);
	assert.equal(h.appState.replyEl?.paused, false, "reply shim reports playing");
	h.fakeSink.emitPlayed(2400);
	assert.equal(h.counts.firstSound, 1);
	h.fakeSink.emitPlayed(4800);
	assert.equal(h.counts.advance, 1);
	assert.equal(h.appState.replyEl?.paused, true);
	assert.equal(h.player.speakText("Hello there."), true);
	assert.equal(h.sends.length, 1, "cache replay sends nothing");
	await tick();
	assert.equal(h.rec.pushes.length, 2);
	assert.deepEqual(h.rec.pushes[1], samples);
	h.fakeSink.emitPlayed(4800); // stale pre-clear report: ignored by the F2 guard
	assert.equal(h.counts.advance, 1);
	h.fakeSink.emitPlayed(2432);
	h.fakeSink.emitPlayed(4800);
	assert.equal(h.counts.advance, 2);
	cleanup(h);
});

test("player queues the next chunk gaplessly before the first boundary is played", async () => {
	const h = makeHarness({ chunkChars: 30 });
	const pcm1 = seqPcm(4800, 0);
	const pcm2 = seqPcm(4800, 9000);
	assert.equal(h.player.speakText("One sentence here. Two sentence here now."), true);
	assert.equal(h.sends.length, 1);
	h.player.finishVoiceWait(); // app.js finishes the TTS wait before landing audio
	h.player.handleSpeechAudio(b64(wavBytes(pcm1, 1, 24000)));
	await tick();
	assert.deepEqual(h.rec.pushes[0], pcm1);
	assert.equal(h.sends.length, 2, "depth-1 prefetch sends chunk two at first playback");
	h.player.finishVoiceWait();
	h.player.handleSpeechAudio(b64(wavBytes(pcm2, 1, 24000)));
	assert.equal(h.rec.pushes.length, 2, "second chunk is pushed while the first is still playing");
	assert.deepEqual(concatPcm(h.rec.pushes), concatPcm([pcm1, pcm2]), "sink receives one contiguous PCM stream");
	assert.equal(h.counts.advance, 0);
	h.fakeSink.emitPlayed(2432);
	h.fakeSink.emitPlayed(4864); // crosses the first chunk boundary only
	assert.equal(h.counts.advance, 0, "intermediate boundary does not advance the conversation");
	h.fakeSink.emitPlayed(7296);
	h.fakeSink.emitPlayed(9600);
	assert.equal(h.counts.advance, 1);
	cleanup(h);
});

test("stopSpeech clears the worklet sink and the reply shim reports paused", async () => {
	const h = makeHarness();
	const samples = seqPcm(4800, 0);
	h.player.speakText("Hello there.");
	h.player.handleSpeechAudio(b64(wavBytes(samples, 1, 24000)));
	await tick();
	assert.equal(h.rec.pushes.length, 1);
	const clearsBefore = h.rec.clears;
	h.player.stopSpeech();
	assert.equal(h.rec.clears, clearsBefore + 1);
	assert.equal(h.appState.replyEl?.paused, true);
	h.fakeSink.emitPlayed(4800);
	assert.equal(h.counts.advance, 0, "played reports after stop are ignored");
	cleanup(h);
});

test("streamed reply frames play gaplessly through the socket hooks and text-played fires once per turn", async () => {
	const h = makeHarness();
	const sentJson: string[] = [];
	const fakeWs = { readyState: 1, send: (s: string) => { sentJson.push(s); }, close: () => {}, onopen: null, onmessage: null, onclose: null, onerror: null };
	const socket = createVoiceSocket({
		getChatId: () => "chat1",
		onReplyFrame: (f: unknown) => h.player.handleReplyFrame(f as never),
		onReplyEnd: (m: unknown) => h.player.handleReplyEnd(m as never),
		makeWebSocket: () => fakeWs,
	} as never);
	const pcmA = seqPcm(4800, 0);
	const pcmB = seqPcm(4800, 9000);
	const frame = (pcm: Int16Array) => buildVoiceBinaryFrame(2, 7, new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength));
	const ret = socket.handleMessageData(frame(pcmA), true);
	assert.ok(ret && ret.kind === 2);
	await tick();
	assert.equal(h.rec.clears, 1);
	assert.deepEqual(h.rec.pushes[0], pcmA);
	socket.handleMessageData(frame(pcmB), true);
	await tick();
	assert.equal(h.rec.clears, 1, "no clear between streamed frames");
	assert.deepEqual(concatPcm(h.rec.pushes), concatPcm([pcmA, pcmB]));
	h.fakeSink.emitPlayed(2400);
	assert.deepEqual(h.counts.textPlayed, [7]);
	h.fakeSink.emitPlayed(4864);
	h.fakeSink.emitPlayed(7296);
	h.fakeSink.emitPlayed(9600);
	assert.deepEqual(h.counts.textPlayed, [7], "reply.text-played is sent once per streamed turn");
	assert.equal(h.player.streamedPlayed(7), 9600);
	socket.handleMessageData(JSON.stringify({ type: "reply.end", turnId: 7, chatId: "chat1" }));
	assert.equal(h.player.streamedPlayed(7), 9600);
	assert.equal(h.appState.replyEl?.paused, true);
	socket.handleMessageData(frame(pcmA), true); // late frame after reply.end: dropped (review F3)
	await tick();
	assert.equal(h.rec.pushes.length, 2);
	sentJson.length = 0;
	assert.equal(socket.sendReplyTextPlayed(7), true);
	assert.deepEqual(JSON.parse(sentJson[0]) as unknown, { type: "reply.text-played", turnId: 7, chatId: "chat1" });
	cleanup(h);
});

test("streamed frames are dropped while a speakText sequence is active", async () => {
	const h = makeHarness();
	const fakeWs = { readyState: 1, send: () => {}, close: () => {}, onopen: null, onmessage: null, onclose: null, onerror: null };
	const socket = createVoiceSocket({
		getChatId: () => "chat1",
		onReplyFrame: (f: unknown) => h.player.handleReplyFrame(f as never),
		onReplyEnd: (m: unknown) => h.player.handleReplyEnd(m as never),
		makeWebSocket: () => fakeWs,
	} as never);
	assert.equal(h.player.speakText("Hello there."), true);
	const pcm = seqPcm(4800, 0);
	socket.handleMessageData(buildVoiceBinaryFrame(2, 9, new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength)), true);
	await tick();
	assert.equal(h.rec.pushes.length, 0);
	assert.deepEqual(h.counts.textPlayed, []);
	assert.equal(h.player.streamedPlayed(9), 0);
	cleanup(h);
});

test("short utterance under the 100ms prime is padded so it plays and finishes", async () => {
	const h = makeHarness();
	const samples = seqPcm(1200, 0);
	assert.equal(h.player.speakText("Hi."), true);
	h.player.handleSpeechAudio(b64(wavBytes(samples, 1, 24000)));
	await tick();
	assert.equal(h.rec.pushes.length, 2, "chunk plus silence pad to the prime threshold");
	assert.deepEqual(h.rec.pushes[0], samples);
	assert.ok(h.rec.pushes[1].every((v) => v === 0));
	assert.equal(h.rec.pushes[1].length, 1200);
	h.fakeSink.emitPlayed(2400);
	assert.equal(h.counts.advance, 1);
	cleanup(h);
});

test("stop during sink init drops queued streamed frames instead of playing after barge-in", async () => {
	let resolveSink: (s: unknown) => void = () => { throw new Error("unset"); };
	const deferred = new Promise<unknown>((res) => { resolveSink = res; });
	const h = makeHarness({ makeWorkletSink: async () => await deferred });
	const pcm = seqPcm(4800, 0);
	h.player.handleReplyFrame({ turnId: 11, payload: new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength) } as never);
	h.player.stopSpeech();
	resolveSink(h.fakeSink);
	await tick();
	await tick();
	assert.equal(h.rec.pushes.length, 0);
	assert.equal(h.appState.replyEl?.paused, true);
	assert.equal(h.player.streamedPlayed(11), 0);
	cleanup(h);
});

test("element fallback plays the WAV through one Audio element when worklet init fails", async () => {
	const audioInstances: FakeAudio[] = [];
	class FakeAudio {
		paused = true;
		src = "";
		muted = false;
		currentTime = 0;
		onended: (() => void) | null = null;
		onerror: unknown = null;
		playCalls = 0;
		constructor() { audioInstances.push(this); }
		play(): Promise<void> { this.playCalls++; this.paused = false; return Promise.resolve(); }
		pause(): void { this.paused = true; }
	}
	setGlobal("Audio", FakeAudio);
	const h = makeHarness({ makeWorkletSink: async () => { throw new Error("worklet unavailable"); } });
	const samples = seqPcm(4800, 0);
	assert.equal(h.player.speakText("Hello there."), true);
	h.player.handleSpeechAudio(b64(wavBytes(samples, 1, 24000)));
	await tick();
	await tick();
	assert.equal(audioInstances.length, 1);
	const inst = audioInstances[0];
	assert.equal(inst.playCalls, 1);
	assert.ok(inst.src.startsWith("blob:"));
	assert.equal(h.counts.firstSound, 1);
	inst.onended?.();
	assert.equal(h.counts.advance, 1);
	setGlobal("Audio", undefined);
	cleanup(h);
});

test("B1: pausePlayback/resumePlayback hold a streamed reply at the reported played count", async () => {
	const h = makeHarness();
	const fakeWs = { readyState: 1, send: () => {}, close: () => {}, onopen: null, onmessage: null, onclose: null, onerror: null };
	const socket = createVoiceSocket({
		getChatId: () => "chat1",
		onReplyFrame: (f: unknown) => h.player.handleReplyFrame(f as never),
		onReplyEnd: (m: unknown) => h.player.handleReplyEnd(m as never),
		makeWebSocket: () => fakeWs,
	} as never);
	const pcm = seqPcm(9600, 0);
	socket.handleMessageData(buildVoiceBinaryFrame(2, 7, new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength)), true);
	await tick();
	h.fakeSink.emitPlayed(2400);
	assert.deepEqual(h.counts.textPlayed, [7]);
	assert.equal(h.player.streamedPlayed(7), 2400);
	assert.deepEqual(h.player.pausePlayback(), { played: 2400, turnId: 7 });
	assert.equal(h.rec.pauses, 1);
	assert.equal(h.player.isSpeaking(), false);
	assert.equal(h.player.playedSamples(), 2400);
	assert.equal(h.player.resumePlayback(), true);
	assert.equal(h.rec.resumes, 1);
	assert.equal(h.player.isSpeaking(), true);
	cleanup(h);
});

test("B1: pausePlayback is a no-op when nothing is playing", () => {
	const h = makeHarness();
	assert.equal(h.player.pausePlayback(), null);
	assert.equal(h.rec.pauses, 0);
	assert.equal(h.player.resumePlayback(), false);
	assert.equal(h.player.isSpeaking(), false);
	assert.equal(h.player.playedSamples(), 0);
	cleanup(h);
});

test("B1: pause/resume also hold the element-fallback player", async () => {
	const audioInstances: FakeAudio[] = [];
	class FakeAudio {
		paused = true;
		src = "";
		muted = false;
		currentTime = 0;
		onended: (() => void) | null = null;
		onerror: unknown = null;
		playCalls = 0;
		constructor() { audioInstances.push(this); }
		play(): Promise<void> { this.playCalls++; this.paused = false; return Promise.resolve(); }
		pause(): void { this.paused = true; }
	}
	setGlobal("Audio", FakeAudio);
	const h = makeHarness({ makeWorkletSink: async () => { throw new Error("worklet unavailable"); } });
	assert.equal(h.player.speakText("Hello there."), true);
	h.player.handleSpeechAudio(b64(wavBytes(seqPcm(4800, 0), 1, 24000)));
	await tick();
	await tick();
	assert.equal(audioInstances.length, 1);
	const inst = audioInstances[0];
	assert.equal(inst.playCalls, 1);
	assert.equal(inst.paused, false);
	assert.deepEqual(h.player.pausePlayback(), { played: 0, turnId: null });
	assert.equal(inst.paused, true);
	assert.equal(h.player.isSpeaking(), false);
	assert.equal(h.player.resumePlayback(), true);
	assert.equal(inst.playCalls, 2);
	assert.equal(inst.paused, false);
	inst.onended?.();
	assert.equal(h.counts.advance, 1);
	setGlobal("Audio", undefined);
	cleanup(h);
});

test("B1: echoFallback routes the scheduled node through a local RTCPeerConnection pair", async () => {
	class FakeNode {
		static instance: FakeNode | null = null;
		messages: unknown[] = [];
		connects: unknown[] = [];
		disconnected = false;
		port: { postMessage: (m: unknown) => void; onmessage: ((e: { data: { played?: unknown } }) => void) | null };
		constructor(_ctx: unknown, _name: string, _opts: unknown) {
			this.port = { postMessage: (m: unknown) => { this.messages.push(m); }, onmessage: null };
			FakeNode.instance = this;
		}
		connect(dest: unknown): void { this.connects.push(dest); }
		disconnect(_dest?: unknown): void { this.disconnected = true; }
	}
	const pcInstances: FakePC[] = [];
	class FakePC {
		handlers = new Map<string, (e: never) => void>();
		tracks: unknown[] = [];
		localDescription: unknown = null;
		remoteDescription: unknown = null;
		closed = false;
		constructor() { pcInstances.push(this); }
		addEventListener(t: string, f: (e: never) => void): void { this.handlers.set(t, f); }
		addTrack(track: unknown): void { this.tracks.push(track); }
		async createOffer(): Promise<unknown> { return { type: "offer" }; }
		async createAnswer(): Promise<unknown> { return { type: "answer" }; }
		setLocalDescription(d: unknown): void { this.localDescription = d; }
		setRemoteDescription(d: unknown): void { this.remoteDescription = d; }
		async addIceCandidate(_c: unknown): Promise<void> {}
		close(): void { this.closed = true; }
	}
	const audioEls: FakeAudioEl[] = [];
	class FakeAudioEl {
		srcObject: unknown = null;
		autoplay = false;
		playCalls = 0;
		constructor() { audioEls.push(this); }
		play(): Promise<void> { this.playCalls++; return Promise.resolve(); }
	}
	const track = { kind: "audio", id: "t1" };
	const destNode = {
		id: "streamDest",
		stream: { getTracks: () => [track] },
		connect: (_d: unknown) => {},
		disconnect: (_d?: unknown) => {},
	};
	const fakeCtx = {
		sampleRate: 24000,
		destination: { id: "dest" },
		state: "running",
		audioWorklet: { addModule: async (_u: string) => {} },
		resume: async () => {},
		close: async () => {},
		createMediaStreamDestination: () => destNode,
	};
	setGlobal("AudioWorkletNode", FakeNode);
	setGlobal("RTCPeerConnection", FakePC);
	setGlobal("Audio", FakeAudioEl);
	const sink = await createWorkletSink({
		audioContextFactory: () => fakeCtx,
		onPlayed: () => {},
		workletUrl: "fake://player-worklet.js",
		echoFallback: true,
	} as never);
	await tick();
	const node = FakeNode.instance;
	assert.ok(node);
	assert.ok(node.connects.includes(destNode), "node routes into the media-stream destination");
	assert.ok(!node.connects.includes(fakeCtx.destination), "node must not also connect directly (double routing)");
	assert.equal(pcInstances.length, 2);
	assert.deepEqual(pcInstances[0].tracks, [track]);
	assert.ok(pcInstances[1].remoteDescription, "second peer received the offer description");
	pcInstances[1].handlers.get("track")?.({ streams: ["rs"] } as never);
	assert.equal(audioEls.length, 1);
	assert.equal(audioEls[0].srcObject, "rs");
	assert.equal(audioEls[0].playCalls, 1);
	sink.push(new Int16Array([1, -2, 3]));
	assert.deepEqual(node.messages, [{ type: "push", samples: new Int16Array([1, -2, 3]) }]);
	await sink.dispose();
	assert.ok(pcInstances.every((pc) => pc.closed), "dispose closes both echo peers");
	setGlobal("AudioWorkletNode", undefined);
	setGlobal("RTCPeerConnection", undefined);
	setGlobal("Audio", undefined);
});

test("B1: echoFallback setup failure falls back to the direct destination", async () => {
	class FakeNode {
		static instance: FakeNode | null = null;
		connects: unknown[] = [];
		port: { postMessage: (m: unknown) => void; onmessage: ((e: { data: { played?: unknown } }) => void) | null };
		constructor(_ctx: unknown, _name: string, _opts: unknown) {
			this.port = { postMessage: (_m: unknown) => {}, onmessage: null };
			FakeNode.instance = this;
		}
		connect(dest: unknown): void { this.connects.push(dest); }
		disconnect(_dest?: unknown): void {}
	}
	class ThrowingPC { constructor() { throw new Error("RTC unavailable"); } }
	const destNode = {
		id: "streamDest",
		stream: { getTracks: () => [{ kind: "audio" }] },
		connect: (_d: unknown) => {},
		disconnect: (_d?: unknown) => {},
	};
	const fakeCtx = {
		sampleRate: 24000,
		destination: { id: "dest" },
		state: "running",
		audioWorklet: { addModule: async (_u: string) => {} },
		resume: async () => {},
		close: async () => {},
		createMediaStreamDestination: () => destNode,
	};
	setGlobal("AudioWorkletNode", FakeNode);
	setGlobal("RTCPeerConnection", ThrowingPC);
	const sink = await createWorkletSink({
		audioContextFactory: () => fakeCtx,
		onPlayed: () => {},
		workletUrl: "fake://player-worklet.js",
		echoFallback: true,
	} as never);
	const node = FakeNode.instance;
	assert.ok(node);
	assert.ok(node.connects.includes(fakeCtx.destination), "direct destination used after echo failure");
	assert.equal(node.connects[node.connects.length - 1], fakeCtx.destination, "direct destination is the final routing");
	sink.push(new Int16Array([7]));
	await sink.dispose();
	setGlobal("AudioWorkletNode", undefined);
	setGlobal("RTCPeerConnection", undefined);
});

test("B1 review F5: echo negotiation failure closes constructed peers and falls back to destination", async () => {
	class FakeNode {
		static instance: FakeNode | null = null;
		connects: unknown[] = [];
		port: { postMessage: (m: unknown) => void; onmessage: ((e: { data: { played?: unknown } }) => void) | null };
		constructor(_ctx: unknown, _name: string, _opts: unknown) {
			this.port = { postMessage: (_m: unknown) => {}, onmessage: null };
			FakeNode.instance = this;
		}
		connect(dest: unknown): void { this.connects.push(dest); }
		disconnect(_dest?: unknown): void {}
	}
	const pcInstances: FakePC[] = [];
	class FakePC {
		closed = false;
		constructor() { pcInstances.push(this); }
		addEventListener(_t: string, _f: unknown): void {}
		addTrack(_track: unknown, _stream: unknown): void {}
		async createOffer(): Promise<unknown> { throw new Error("offer failed"); }
		async createAnswer(): Promise<unknown> { return { type: "answer" }; }
		setLocalDescription(_d: unknown): void {}
		setRemoteDescription(_d: unknown): void {}
		async addIceCandidate(_c: unknown): Promise<void> {}
		close(): void { this.closed = true; }
	}
	const destNode = {
		id: "streamDest",
		stream: { getTracks: () => [{ kind: "audio" }] },
		connect: (_d: unknown) => {},
		disconnect: (_d?: unknown) => {},
	};
	const fakeCtx = {
		sampleRate: 24000,
		destination: { id: "dest" },
		state: "running",
		audioWorklet: { addModule: async (_u: string) => {} },
		resume: async () => {},
		close: async () => {},
		createMediaStreamDestination: () => destNode,
	};
	setGlobal("AudioWorkletNode", FakeNode);
	setGlobal("RTCPeerConnection", FakePC);
	const sink = await createWorkletSink({
		audioContextFactory: () => fakeCtx,
		onPlayed: () => {},
		workletUrl: "fake://player-worklet.js",
		echoFallback: true,
	} as never);
	const node = FakeNode.instance;
	assert.ok(node);
	assert.equal(pcInstances.length, 2, "both peers constructed before the offer failed");
	assert.ok(pcInstances.every((pc) => pc.closed), "failed negotiation closes every constructed peer (no leak)");
	assert.ok(node.connects.includes(fakeCtx.destination), "direct destination used after echo failure");
	sink.push(new Int16Array([9]));
	await sink.dispose();
	setGlobal("AudioWorkletNode", undefined);
	setGlobal("RTCPeerConnection", undefined);
});

