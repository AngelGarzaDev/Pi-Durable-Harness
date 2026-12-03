// Browser voice helpers (public/voice-view.js): text cleaned for speech, auto-read decisions, WAV encoding.
import { test } from "node:test";
import assert from "node:assert/strict";
import { autoReadStep, cleanForSpeech, encodeWav } from "../public/voice-view.js";

test("cleanForSpeech drops code blocks and markdown marks", () => {
	assert.equal(cleanForSpeech("Run **this**:\n```bash\nrm -rf /\n```\n- `ok`  # Title"), "Run this: code omitted - ok Title");
	assert.equal(cleanForSpeech(undefined as unknown as string), "");
});

test("auto-read: the first reply in a chat is recorded, not spoken", () => {
	const first = autoReadStep({ baseline: undefined }, "Hello");
	assert.equal(first.speak, false);
	assert.equal(first.state.baseline, "Hello");
});

test("auto-read: a new reply is spoken once, the same reply is not spoken again", () => {
	const a = autoReadStep({ baseline: "Hello" }, "Second answer");
	assert.equal(a.speak, true);
	const again = autoReadStep(a.state, "Second answer");
	assert.equal(again.speak, false);
});

test("auto-read: a tool step at the end (null text) changes nothing", () => {
	const s = { baseline: "Hello" };
	const r = autoReadStep(s, null);
	assert.equal(r.speak, false);
	assert.deepEqual(r.state, s);
});

test("encodeWav writes a 16 kHz mono 16-bit WAV with clamped samples", async () => {
	const blob = encodeWav(new Float32Array([0, 1, -1, 2]), 16000);
	assert.equal(blob.type, "audio/wav");
	const b = Buffer.from(await blob.arrayBuffer());
	assert.equal(b.toString("ascii", 0, 4), "RIFF");
	assert.equal(b.toString("ascii", 8, 12), "WAVE");
	assert.equal(b.readUInt16LE(22), 1, "mono");
	assert.equal(b.readUInt32LE(24), 16000, "sample rate");
	assert.equal(b.readUInt16LE(34), 16, "bits per sample");
	assert.equal(b.readUInt32LE(40), 8, "data bytes");
	assert.equal(b.readInt16LE(44), 0);
	assert.equal(b.readInt16LE(46), 32767);
	assert.equal(b.readInt16LE(48), -32768);
	assert.equal(b.readInt16LE(50), 32767, "clamped");
});
