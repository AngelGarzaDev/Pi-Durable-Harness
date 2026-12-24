// Voice debug capture (VF3): opt-in, in-memory event/audio retention and the
// downloadable ZIP bundle, exercised with an injected clock and fake samples.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createDebugCapture } from "../public/voice/debug-capture.js";

const root = join(import.meta.dirname, "..");
const BASE = Date.parse("2026-12-24T12:00:00");

function makeCapture() {
	let nowMs = BASE;
	const dbg = createDebugCapture({ now: () => nowMs });
	return {
		dbg,
		setNow: (v: number) => { nowMs = v; },
		advance: (ms: number) => { nowMs += ms; },
	};
}

function crc32(bytes: Uint8Array): number {
	let c = 0xffffffff;
	for (let i = 0; i < bytes.length; i++) {
		c ^= bytes[i];
		for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
	}
	return (c ^ 0xffffffff) >>> 0;
}

function parseZip(bytes: Uint8Array) {
	const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const entries: Array<{ name: string; method: number; crc: number; data: Uint8Array }> = [];
	let off = 0;
	while (off + 4 <= bytes.length && dv.getUint32(off, true) === 0x04034b50) {
		const method = dv.getUint16(off + 8, true);
		const crc = dv.getUint32(off + 14, true);
		const size = dv.getUint32(off + 18, true);
		const nameLen = dv.getUint16(off + 26, true);
		const extraLen = dv.getUint16(off + 28, true);
		const name = new TextDecoder().decode(bytes.subarray(off + 30, off + 30 + nameLen));
		const dataStart = off + 30 + nameLen + extraLen;
		entries.push({ name, method, crc, data: bytes.subarray(dataStart, dataStart + size) });
		off = dataStart + size;
	}
	return { entries, nextSig: off + 4 <= bytes.length ? dv.getUint32(off, true) : 0 };
}

async function bundleDoc(dbg: ReturnType<typeof createDebugCapture>) {
	const bundle = await dbg.buildBundle();
	const bytes = new Uint8Array(await bundle.blob.arrayBuffer());
	const { entries, nextSig } = parseZip(bytes);
	const eventsEntry = entries.find((e) => e.name === "events.json");
	assert.ok(eventsEntry, "bundle carries events.json");
	const doc = JSON.parse(new TextDecoder().decode(eventsEntry.data));
	return { bundle, bytes, entries, nextSig, doc };
}

function wavRate(bytes: Uint8Array): number {
	assert.equal(new TextDecoder().decode(bytes.subarray(0, 4)), "RIFF");
	return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(24, true);
}

test("VF3 opt-in: nothing is recorded while capture is off", async () => {
	const { dbg } = makeCapture();
	assert.equal(dbg.isEnabled(), false);
	assert.equal(dbg.record("voice-msg", { msg: "hi" }), false);
	assert.equal(dbg.noteMicSamples(1, new Float32Array(16)), false);
	assert.equal(dbg.finaliseMicTurn(1, "closed"), false);
	assert.equal(dbg.noteReplyPcm("stream:1", new Int16Array(16)), false);
	assert.equal(dbg.noteMicWav(new Uint8Array([1, 2, 3])), false);
	const { entries, doc } = await bundleDoc(dbg);
	assert.deepEqual(entries.map((e) => e.name), ["events.json"]);
	assert.deepEqual(doc.events, []);
	assert.deepEqual(doc.turns, []);
});

test("VF3 toggling off clears retained events and audio", async () => {
	const { dbg } = makeCapture();
	dbg.setEnabled(true);
	dbg.record("voice-msg", { msg: "hello" });
	dbg.noteMicSamples(5, new Float32Array(32).fill(0.5));
	dbg.finaliseMicTurn(5, "closed");
	assert.equal(dbg.toggle(), false);
	dbg.setEnabled(true);
	const { doc } = await bundleDoc(dbg);
	assert.deepEqual(doc.turns, []);
	assert.deepEqual(doc.events.map((e: { type: string }) => e.type), ["debug.enabled"]);
});

test("VF3 event ring keeps only the newest 2000 events", async () => {
	const { dbg } = makeCapture();
	dbg.setEnabled(true); // records debug.enabled
	for (let i = 0; i < 2010; i++) dbg.record("e" + i, { i });
	const { doc } = await bundleDoc(dbg);
	assert.equal(doc.events.length, 2000);
	assert.equal(doc.events[0].type, "e10");
	assert.equal(doc.events[1999].type, "e2009");
});

test("VF3 retention keeps the last 10 turns", async () => {
	const { dbg } = makeCapture();
	dbg.setEnabled(true);
	for (let turn = 1; turn <= 12; turn++) {
		dbg.noteMicSamples(turn, new Float32Array(160).fill(0.1));
		dbg.finaliseMicTurn(turn, "closed");
	}
	const { doc } = await bundleDoc(dbg);
	assert.equal(doc.turns.length, 10);
	assert.equal(doc.turns[0].turnId, 3);
	assert.equal(doc.turns[9].turnId, 12);
});

test("VF3 retention drops turns older than five minutes", async () => {
	const { dbg, advance } = makeCapture();
	dbg.setEnabled(true);
	dbg.noteMicSamples(1, new Float32Array(160).fill(0.1));
	dbg.finaliseMicTurn(1, "closed");
	advance(301_000);
	dbg.noteMicSamples(2, new Float32Array(160).fill(0.1));
	dbg.finaliseMicTurn(2, "closed");
	const { doc } = await bundleDoc(dbg);
	assert.deepEqual(doc.turns.map((t: { turnId: number }) => t.turnId), [2]);
});

test("VF3 retention evicts oldest turns past 20 MB of audio", async () => {
	const { dbg } = makeCapture();
	dbg.setEnabled(true);
	for (let turn = 1; turn <= 6; turn++) {
		dbg.noteMicSamples(turn, new Float32Array(2_000_000).fill(0.1)); // Float32 RAM accounting: 8 MB each (L5)
		dbg.finaliseMicTurn(turn, "closed");
	}
	const { doc } = await bundleDoc(dbg);
	assert.deepEqual(doc.turns.map((t: { turnId: number }) => t.turnId), [5, 6], "mic turns count Float32 RAM (4 B/sample) toward the 20 MB cap (L5)");
});

test("VF3 events are sanitized: controls stripped, strings capped at 200, transcript fields dropped", async () => {
	const { dbg } = makeCapture();
	dbg.setEnabled(true);
	const ctrl = String.fromCharCode(1);
	dbg.record("bad" + ctrl + "type", {
		msg: "a" + ctrl + "b  ",
		detail: "x".repeat(300),
		transcript: "secret words",
		pendingText: "hidden",
		pendingAutoText: "hidden too",
		n: 1.5,
		ok: true,
		obj: { a: 1 },
		arr: [1],
	});
	const { doc } = await bundleDoc(dbg);
	const ev = doc.events.find((e: { type: string }) => e.type.startsWith("bad"));
	assert.ok(ev, "sanitized event present");
	assert.equal(ev.data.msg, "a b");
	assert.equal(ev.data.detail.length, 200);
	assert.equal(ev.data.n, 1.5);
	assert.equal(ev.data.ok, true);
	for (const dropped of ["transcript", "pendingText", "pendingAutoText", "obj", "arr"]) {
		assert.ok(!(dropped in ev.data), dropped + " must be dropped");
	}
});

test("VF3 snapshot carries only safe scalar fields", () => {
	const { dbg } = makeCapture();
	const snap = dbg.snapshot({
		convoPhase: "hearing", convoOn: true, convoGen: 3, sttPending: false, ttsPending: true,
		follow: true, ws: { readyState: 1 }, replyEl: { paused: false },
		pendingText: "nope", pendingAutoText: "nope either",
	});
	assert.deepEqual(snap, {
		phase: "hearing", convoOn: true, gen: 3, sttPending: false, ttsPending: true,
		follow: true, wsReady: 1, replyPaused: false,
	});
});

test("VF3 bundle: store ZIP with events.json, mic/reply/clip WAVs, CRCs and clock filename", async () => {
	const { dbg } = makeCapture();
	dbg.setEnabled(true);
	dbg.noteMicSamples(7, new Float32Array(16000).fill(0.25));
	dbg.finaliseMicTurn(7, "closed");
	dbg.noteReplyPcm("stream:99", new Int16Array(24000).fill(1000));
	dbg.finaliseReplyTurn("stream:99", "ended");
	dbg.noteMicWav(new Uint8Array([82, 73, 70, 70, 1, 2]));
	const { bundle, entries, nextSig, doc } = await bundleDoc(dbg);
	assert.equal(bundle.filename, "voice-debug-20261224-120000.zip");
	assert.deepEqual(entries.map((e) => e.name), ["events.json", "mic-7.wav", "reply-stream-99.wav", "mic-clip-1.wav"]);
	for (const entry of entries) {
		assert.equal(entry.method, 0, entry.name + " stored");
		assert.equal(entry.crc, crc32(entry.data), entry.name + " crc");
		assert.equal(entry.data.length, entry.data.length);
	}
	assert.equal(nextSig, 0x02014b50, "central directory follows the local entries");
	assert.deepEqual(
		doc.turns.map((t: { file: string; kind: string; turnId: number | null; key: string | null; outcome: string; samples: number }) => [t.file, t.kind, t.turnId, t.key, t.outcome, t.samples]),
		[
			["mic-7.wav", "mic", 7, null, "closed", 16000],
			["reply-stream-99.wav", "reply", null, "stream:99", "ended", 24000],
			["mic-clip-1.wav", "mic", null, null, "clip", 0],
		],
	);
	const byName = new Map(entries.map((e) => [e.name, e.data]));
	assert.equal(wavRate(byName.get("mic-7.wav")!), 16000);
	assert.equal(wavRate(byName.get("reply-stream-99.wav")!), 24000);
	assert.deepEqual([...byName.get("mic-clip-1.wav")!], [82, 73, 70, 70, 1, 2]);
});

test("VF3 wiring pins: hooks in the voice modules, buttons in the composer, module stays pure", () => {
	const read = (rel: string) => readFileSync(join(root, rel), "utf8");
	const debugJs = read("public/voice/debug-capture.js");
	const appJs = read("public/app.js");
	const captureJs = read("public/voice/capture.js");
	const playerJs = read("public/voice/player.js");
	const bargeJs = read("public/voice/barge-in.js");
	const conversationJs = read("public/voice/conversation.js");
	const indexHtml = read("public/index.html");
	const stateJs = read("public/state.js");
	assert.doesNotMatch(debugJs, /\bdocument\b/, "debug module must not touch the DOM");
	assert.doesNotMatch(debugJs, /\bwindow\b/, "debug module must not touch window");
	assert.doesNotMatch(debugJs, /fetch\(/, "debug module must not send anything");
	assert.doesNotMatch(debugJs, /WebSocket/, "debug module must not open sockets");
	assert.doesNotMatch(debugJs, /localStorage/, "debug capture is per-load only, never persisted");
	assert.ok(appJs.includes("import { createDebugCapture } from \"./voice/debug-capture.js\";"));
	assert.equal(appJs.split("debug: voiceDebug").length - 1, 4, "every voice factory gets the debug dep");
	assert.ok(appJs.includes("URL.createObjectURL(bundle.blob)"));
	assert.ok(appJs.includes("a.download = bundle.filename"));
	assert.ok(appJs.includes("voicedebugBtn.hidden = !(msg.ttsAvailable === true || msg.sttAvailable === true)"));
	assert.ok(captureJs.includes("noteMicSamples") && captureJs.includes("finaliseMicTurn"));
	assert.ok(playerJs.includes("noteReplyPcm") && playerJs.includes("finaliseReplyTurn"));
	assert.ok(bargeJs.includes("barge.start"));
	assert.ok(conversationJs.includes("voice-msg"));
	assert.ok(indexHtml.includes("id=\"voicedebug\""));
	assert.ok(indexHtml.includes("id=\"voicedebugdownload\""));
	assert.doesNotMatch(indexHtml, /id="voicedebug[^>]*form-status/, "debug buttons are not form-status elements");
	assert.ok(stateJs.includes("export const voicedebugBtn = document.getElementById(\"voicedebug\");"));
});

test("VF3 M1 regression: an unfinalised reply orphan cannot evict newer finalised turns at bundle time", async () => {
	const { dbg, advance } = makeCapture();
	dbg.setEnabled(true);
	dbg.noteReplyPcm("seq:1", new Int16Array(2400).fill(7)); // never finalised; last touch is oldest
	advance(1000);
	for (let turn = 1; turn <= 10; turn++) {
		dbg.noteMicSamples(turn, new Float32Array(160).fill(0.1));
		dbg.finaliseMicTurn(turn, "closed");
		advance(1000);
	}
	const { doc } = await bundleDoc(dbg);
	assert.deepEqual(doc.turns.map((t: { file: string }) => t.file), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => "mic-" + n + ".wav"), "in-progress entries order by last touch, not bundle time");
});

test("VF3 M1 regression: in-progress growth is bounded while noting (orphan seq replies)", async () => {
	const { dbg, advance } = makeCapture();
	dbg.setEnabled(true);
	for (let i = 1; i <= 12; i++) {
		dbg.noteReplyPcm("seq:" + i, new Int16Array(2400).fill(3));
		advance(1000);
	}
	const { doc } = await bundleDoc(dbg);
	assert.deepEqual(doc.turns.map((t: { file: string }) => t.file), [3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map((n) => "reply-seq-" + n + ".wav"));
	assert.ok(doc.turns.every((t: { outcome: string }) => t.outcome === "in-progress"));
});

test("VF3 L2: a long turn is retained when it finalises, age measured from finalisation", async () => {
	const { dbg, advance } = makeCapture();
	dbg.setEnabled(true);
	dbg.noteMicSamples(1, new Float32Array(160).fill(0.1));
	advance(360_000); // six minutes of speech
	dbg.finaliseMicTurn(1, "closed");
	const { doc } = await bundleDoc(dbg);
	assert.deepEqual(doc.turns.map((t: { turnId: number }) => t.turnId), [1]);
});
