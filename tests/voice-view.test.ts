// Browser voice helpers (public/voice-view.js): text cleaned for speech, auto-read decisions, WAV encoding.
import { test } from "node:test";
import assert from "node:assert/strict";
import { autoReadStep, cleanForSpeech, encodeWav, vadStep, VAD_RMS_THRESHOLD, VAD_ARM_MS, VAD_SILENCE_MS, VAD_POLL_MS } from "../public/voice-view.js";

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

// vadStep(state, rms, dtMs) -> { state, endpoint }: loud ticks (rms >= 0.02) add dtMs to speechMs and reset
// silenceMs, speechMs >= 250 arms, and while armed quiet ticks add to silenceMs with endpoint at >= 1200.
function vadAfter(steps: number, rms: number, state: { speechMs: number; silenceMs: number; armed: boolean }, dtMs = 100) {
	let s = state;
	let endpoint = false;
	for (let i = 0; i < steps; i++) {
		const r = vadStep(s, rms, dtMs);
		s = r.state;
		endpoint = r.endpoint;
	}
	return { state: s, endpoint };
}

test("vadStep constants are the Card 2 thresholds", () => {
	assert.equal(VAD_RMS_THRESHOLD, 0.02);
	assert.equal(VAD_ARM_MS, 250);
	assert.equal(VAD_SILENCE_MS, 1200);
	assert.equal(VAD_POLL_MS, 100);
});

test("vadStep never endpoints before armed: silence from a fresh state only stays unarmed", () => {
	const r = vadAfter(50, 0, { speechMs: 0, silenceMs: 0, armed: false });
	assert.equal(r.endpoint, false);
	assert.equal(r.state.armed, false);
	assert.equal(r.state.speechMs, 0);
	assert.equal(r.state.silenceMs, 0);
	const empty = vadStep({} as { speechMs: number; silenceMs: number; armed: boolean }, 0, 5000);
	assert.equal(empty.endpoint, false);
	assert.equal(empty.state.armed, false);
});

test("vadStep noise-only input below the threshold never arms", () => {
	const r = vadAfter(30, 0.019, { speechMs: 0, silenceMs: 0, armed: false });
	assert.equal(r.endpoint, false);
	assert.equal(r.state.armed, false);
	assert.equal(r.state.speechMs, 0);
});

test("vadStep arms after 250ms of speech (rms at the threshold counts) and endpoints after 1200ms of silence", () => {
	const two = vadAfter(2, VAD_RMS_THRESHOLD, { speechMs: 0, silenceMs: 0, armed: false });
	assert.equal(two.state.speechMs, 200);
	assert.equal(two.state.armed, false);
	const armed = vadStep(two.state, VAD_RMS_THRESHOLD, 100);
	assert.equal(armed.state.speechMs, 300);
	assert.equal(armed.state.armed, true);
	assert.equal(armed.endpoint, false);
	const almost = vadAfter(11, 0, armed.state);
	assert.equal(almost.state.silenceMs, 1100);
	assert.equal(almost.endpoint, false);
	const end = vadStep(almost.state, 0, 100);
	assert.equal(end.state.silenceMs, 1200);
	assert.equal(end.endpoint, true);
});

test("vadStep speech resets accumulated silence, so endpointing needs a fresh 1200ms quiet run", () => {
	const armed = vadAfter(3, 0.5, { speechMs: 0, silenceMs: 0, armed: false }).state;
	const quiet = vadAfter(10, 0, armed);
	assert.equal(quiet.state.silenceMs, 1000);
	assert.equal(quiet.endpoint, false);
	const loud = vadStep(quiet.state, 0.5, 100);
	assert.equal(loud.state.silenceMs, 0);
	assert.equal(loud.endpoint, false);
	const almost = vadAfter(11, 0, loud.state);
	assert.equal(almost.endpoint, false);
	assert.equal(vadStep(almost.state, 0, 100).endpoint, true);
});

test("vadStep is pure: it returns a new state and leaves the input untouched", () => {
	const input = { speechMs: 100, silenceMs: 40, armed: false };
	const r = vadStep(input, 0.5, 100);
	assert.notEqual(r.state, input);
	assert.deepEqual(input, { speechMs: 100, silenceMs: 40, armed: false });
	assert.deepEqual(r.state, { speechMs: 200, silenceMs: 0, armed: false });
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
