// Browser voice helpers (public/views/voice-view.js): text cleaned for speech, auto-read decisions, WAV encoding.
import { test } from "node:test";
import assert from "node:assert/strict";
import { applyEmotionTag, autoReadStep, cleanForSpeech, EMOTION_TAGS, encodeWav, speechCacheKey, speechVoiceKey, speechEmotionTag, splitSpeechChunks, stripEmotionTags, vadStep, VAD_RMS_THRESHOLD, VAD_ARM_MS, VAD_SILENCE_MS, VAD_POLL_MS } from "../public/views/voice-view.js";

test("cleanForSpeech drops code blocks and markdown marks", () => {
	assert.equal(cleanForSpeech("Run **this**:\n```bash\nrm -rf /\n```\n- `ok`  # Title"), "Run this: - ok Title");
assert.equal(cleanForSpeech("Say hi\n```js\nsecret()\nmore"), "Say hi");
assert.equal(cleanForSpeech("See [the docs](https://x.dev/a) now"), "See the docs now");
assert.equal(cleanForSpeech("Go https://x.dev/a today"), "Go today");
assert.equal(cleanForSpeech("A <b>bold</b> move"), "A bold move");
	assert.equal(cleanForSpeech(undefined as unknown as string), "");
});

test("EMOTION_TAGS is the chatterbox-turbo allowlist (bare names, no brackets)", () => {
	assert.deepEqual(EMOTION_TAGS, [
		"advertisement", "angry", "chuckle", "clear throat", "cough", "crying", "dramatic", "fear", "gasp",
		"groan", "happy", "laugh", "narration", "sarcastic", "shush", "sigh", "sniff", "surprised", "whispering",
	]);
});

test("stripEmotionTags removes allowlisted tags case-insensitively and leaves unknown brackets alone", () => {
	// Only the tag text is removed: the spaces that surrounded it stay (cleanForSpeech normalises them).
	assert.equal(stripEmotionTags("[happy] Hello [sigh] world [1] [unknown] [HAPPY] again [clear throat] ok"), " Hello  world [1] [unknown]  again  ok");
	assert.equal(stripEmotionTags("[clear  throat] Hello [ happy ] world"), " Hello  world", "whitespace variants of a known tag are stripped too");
	assert.equal(stripEmotionTags("[1] [note 2] plain"), "[1] [note 2] plain");
	assert.equal(stripEmotionTags(""), "");
	assert.equal(stripEmotionTags(undefined as unknown as string), "");
	for (const tag of EMOTION_TAGS) assert.equal(stripEmotionTags(`a[${tag.toUpperCase()}]b`), "ab", `strips [${tag}] in any case`);
});

test("applyEmotionTag prefixes once, replaces a leading tag, and no-ops for empty or unknown tags", () => {
	assert.equal(applyEmotionTag("Hello", "happy"), "[happy] Hello");
	assert.equal(applyEmotionTag("  Hello  ", "happy"), "[happy] Hello");
	assert.equal(applyEmotionTag("Hello", "HAPPY"), "[happy] Hello", "the tag is canonicalised to its allowlist spelling");
	assert.equal(applyEmotionTag("Hello", ""), "Hello");
	assert.equal(applyEmotionTag("Hello", "bogus"), "Hello");
	assert.equal(applyEmotionTag("Hello", "[happy]"), "Hello", "brackets are not part of the bare tag name");
	assert.equal(applyEmotionTag("", "happy"), "", "never sends a bare tag with no speech");
	assert.equal(applyEmotionTag("[happy] Hello", "happy"), "[happy] Hello", "no double-prefix for the same tag");
	assert.equal(applyEmotionTag(applyEmotionTag("Hello", "happy"), "happy"), "[happy] Hello");
	assert.equal(applyEmotionTag("[happy] Hello", "angry"), "[angry] Hello", "a different leading tag is replaced, not stacked");
	assert.equal(applyEmotionTag("[clear throat] Hello", "clear throat"), "[clear throat] Hello");
	assert.equal(applyEmotionTag("Hello ", ""), "Hello ", "no tag returns the text untrimmed, so an unset style is a byte-identical chunk");
	assert.equal(applyEmotionTag("[happy][sigh] Hello", "angry"), "[angry] Hello", "all leading tags are replaced, not just the first");
});

test("cleanForSpeech never speaks an assistant-authored allowlisted tag, but keeps unknown brackets", () => {
	assert.equal(cleanForSpeech("[happy] Hello **world** [sigh]"), "Hello world");
	assert.equal(cleanForSpeech("[CLEAR THROAT] Hello"), "Hello");
	assert.equal(cleanForSpeech("[clear  throat] Hello [ happy ] world"), "Hello world");
	assert.equal(cleanForSpeech("[1] Hello"), "[1] Hello");
});

test("speechCacheKey separates tags (and unknown tags key like no tag)", () => {
	assert.equal(speechCacheKey("Hello", "happy"), speechCacheKey("Hello", "happy"));
	assert.equal(speechCacheKey("Hello", "HAPPY"), speechCacheKey("Hello", "happy"));
	assert.notEqual(speechCacheKey("Hello", "happy"), speechCacheKey("Hello", "angry"));
	assert.notEqual(speechCacheKey("Hello", "happy"), speechCacheKey("Hello", ""));
	assert.equal(speechCacheKey("Hello", "bogus"), speechCacheKey("Hello", ""));
	assert.notEqual(speechCacheKey("Hello", ""), speechCacheKey("Other", ""));
});

test("speechVoiceKey: the turbo comparison is case-insensitive", () => {
	const enrolled = { enrolled: true };
	assert.equal(speechVoiceKey({ ttsModel: "Chatterbox-Turbo", ttsVoiceSample: enrolled }), "Chatterbox-Turbo|");
});

test("speechEmotionTag: emotion tags are kept only for the turbo (or unset) model", () => {
	assert.equal(speechEmotionTag({ ttsModel: "chatterbox-turbo", ttsEmotion: "happy" }), "happy");
	assert.equal(speechEmotionTag({ ttsModel: "Chatterbox-Turbo", ttsEmotion: "happy" }), "happy");
	assert.equal(speechEmotionTag({ ttsModel: "chatterbox", ttsEmotion: "happy" }), "", "a non-turbo model would speak the tag literally");
	assert.equal(speechEmotionTag({ ttsEmotion: "happy" }), "happy", "an unset model resolves to turbo");
	assert.equal(speechEmotionTag({ ttsModel: "chatterbox" }), "");
});

test("speechCacheKey: the voice key separates cached speech per model/voice; speechVoiceKey omits the clone voice for turbo", () => {
	assert.equal(speechCacheKey("Hello", ""), speechCacheKey("Hello", "", ""));
	assert.notEqual(speechCacheKey("Hello", "", "chatterbox|default"), speechCacheKey("Hello", "", "chatterbox-turbo|"));
	const enrolled = { fileName: "sample.wav", ext: "wav", bytes: 12, uploadedAt: "2026-01-01T00:00:00.000Z", enrolled: true };
	assert.equal(speechVoiceKey({ ttsModel: "chatterbox-turbo", ttsVoiceSample: enrolled }), "chatterbox-turbo|");
	assert.equal(speechVoiceKey({ ttsModel: "chatterbox", ttsVoiceSample: enrolled }), "chatterbox|default");
	assert.equal(speechVoiceKey({ ttsModel: "chatterbox", ttsVoiceSample: { ...enrolled, enrolled: false } }), "chatterbox|");
	assert.equal(speechVoiceKey({ ttsModel: "chatterbox" }), "chatterbox|");
	assert.equal(speechVoiceKey({}), "chatterbox-turbo|");
});

test("splitSpeechChunks: empty and whitespace-only input gives no chunks; short text is one chunk", () => {
	assert.deepEqual(splitSpeechChunks(""), []);
	assert.deepEqual(splitSpeechChunks("   "), []);
	assert.deepEqual(splitSpeechChunks(" \n\t "), []);
	assert.deepEqual(splitSpeechChunks("hello"), ["hello"]);
	assert.deepEqual(splitSpeechChunks("12345", 5), ["12345"]);
});

test("splitSpeechChunks: prefers the last sentence boundary at or before the limit, keeping the following space", () => {
	const chunks = splitSpeechChunks("Hello world. Goodbye world. Extra", 14);
	assert.deepEqual(chunks, ["Hello world. ", "Goodbye world.", " Extra"]);
	assert.equal(chunks[0].endsWith(". "), true); // sliced just after the period and its following space; no char dropped
	assert.equal(chunks.join(""), "Hello world. Goodbye world. Extra");
	// A boundary landing exactly on the limit is used whole.
	assert.equal(splitSpeechChunks("12345. next words here", 6)[0], "12345.");
});

test("splitSpeechChunks: clause, question, exclamation and newline boundaries are all used", () => {
	assert.deepEqual(splitSpeechChunks("One; two; three four", 7), ["One; ", "two; ", "three ", "four"]);
	assert.deepEqual(splitSpeechChunks("What? Really! Yes indeed it is", 8), ["What? ", "Really! ", "Yes ", "indeed ", "it is"]);
	assert.deepEqual(splitSpeechChunks("First line\nSecond line here", 12), ["First line\n", "Second line ", "here"]);
});

test("splitSpeechChunks: without a boundary it hard-splits at the last space before the limit", () => {
	assert.deepEqual(splitSpeechChunks("alpha beta gamma delta", 10), ["alpha ", "beta ", "gamma ", "delta"]);
});

test("splitSpeechChunks: a long token with no spaces or boundaries is hard-cut at the limit", () => {
	assert.deepEqual(splitSpeechChunks("a".repeat(25), 10), ["a".repeat(10), "a".repeat(10), "a".repeat(5)]);
	assert.deepEqual(splitSpeechChunks("x".repeat(1001)), ["x".repeat(1000), "x".repeat(1)]); // default limit 1000
});

test("splitSpeechChunks: a hard cut never splits a surrogate pair straddling the limit", () => {
	// 999 a's + emoji: the limit cut at 1000 would land between the high (999) and low (1000) surrogates.
	const straddle = "a".repeat(999) + "\u{1F600}b";
	const straddleChunks = splitSpeechChunks(straddle, 1000);
	assert.deepEqual(straddleChunks, ["a".repeat(999), "\u{1F600}b"]);
	assert.equal(straddleChunks[0].charCodeAt(straddleChunks[0].length - 1), 97); // no lone high surrogate at the cut
	assert.equal(straddleChunks.join(""), straddle);
	// Emoji ending exactly at the limit (998 a's: high at 998, low at 999) stays whole in chunk 0.
	const atLimit = "a".repeat(998) + "\u{1F600}b";
	const atLimitChunks = splitSpeechChunks(atLimit, 1000);
	assert.deepEqual(atLimitChunks, ["a".repeat(998) + "\u{1F600}", "b"]);
	assert.equal(atLimitChunks[0].length, 1000);
	assert.equal(atLimitChunks.join(""), atLimit);
	// The same guard applies at small limits, including via the last-space path area (space cuts end on a
	// space and never need it, but the universal cut guard keeps every boundary pair-safe).
	assert.deepEqual(splitSpeechChunks("ab\u{1F600}cd", 3), ["ab", "\u{1F600}c", "d"]);
});

test("splitSpeechChunks: limit 1 cannot fit a 2-code-unit emoji unsplit, so the pair is one chunk (never empty)", () => {
	// Documented degenerate case: backing the cut off by 1 would empty the chunk, so the whole pair is
	// taken as a single chunk exceeding the limit by 1; join("") still equals the input exactly.
	assert.deepEqual(splitSpeechChunks("\u{1F600}", 1), ["\u{1F600}"]);
	assert.deepEqual(splitSpeechChunks("a\u{1F600}b", 1), ["a", "\u{1F600}", "b"]);
	for (const chunk of splitSpeechChunks("a\u{1F600}b", 1)) assert.ok(chunk.length > 0, "no empty chunk");
});

test("splitSpeechChunks: every chunk is non-empty and within the limit, and chunks always re-join to the input", () => {
	const cases: Array<[string, number]> = [
		["Hello world. " + "A long sentence without any punctuation at all keeps going and going. ".repeat(4) + "Done!", 20],
		["y".repeat(333), 7],
		["word ".repeat(60).trim(), 13],
		["First. Second; third? Fourth! Fifth\nsixth sentence here", 9],
		["   leading spaces then a fairly long word sequence follows", 10],
		[".!", 1],
		["End; " + "z".repeat(50), 6],
	];
	for (const [input, limit] of cases) {
		const chunks = splitSpeechChunks(input, limit);
		assert.equal(chunks.join(""), input, `chunks re-join exactly (limit ${limit})`);
		for (const chunk of chunks) {
			assert.ok(chunk.length > 0 && chunk.length <= limit, `chunk ${JSON.stringify(chunk)} is non-empty and <= ${limit}`);
		}
	}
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
assert.equal(cleanForSpeech("See <https://x.dev/a> now"), "See now");
assert.equal(cleanForSpeech("a < b and c > d"), "a < b and c d");
assert.equal(cleanForSpeech("[text][1]\n[1]: https://x.dev/a"), "text");
assert.equal(cleanForSpeech("[docs](https://x.dev/a_(b)) now"), "docs now");

});
