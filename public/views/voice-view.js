// Voice helpers for the browser: text prepared for speech, the auto-read decision, and WAV encoding for recorded
// clips. Pure functions, so tests can load this file without a browser (see tests/voice-view.test.ts).

// The bare emotion tag names chatterbox-turbo understands inline in the speech text (the server consumes a
// bracketed tag such as [happy] and never speaks it). Same 19 names as TTS_EMOTION_TAGS on the server.
export const EMOTION_TAGS = [
	"advertisement",
	"angry",
	"chuckle",
	"clear throat",
	"cough",
	"crying",
	"dramatic",
	"fear",
	"gasp",
	"groan",
	"happy",
	"laugh",
	"narration",
	"sarcastic",
	"shush",
	"sigh",
	"sniff",
	"surprised",
	"whispering",
];
const EMOTION_TAG_PATTERN = EMOTION_TAGS.map((tag) => tag.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/ /g, "\\s+")).join("|");
const EMOTION_TAG_RE = new RegExp(`\\[\\s*(${EMOTION_TAG_PATTERN})\\s*\\]`, "gi");
const LEADING_EMOTION_TAG_RE = new RegExp(`^\\s*(?:\\[\\s*(?:${EMOTION_TAG_PATTERN})\\s*\\]\\s*)+`, "i");

function canonicalEmotionTag(tag) {
	const value = String(tag ?? "").trim().toLowerCase();
	return EMOTION_TAGS.includes(value) ? value : "";
}

// Remove allowlisted [tag] occurrences (case-insensitive), leaving unknown brackets such as [1] untouched.
// Only the tag itself is removed; surrounding whitespace is left for cleanForSpeech to normalise.
export function stripEmotionTags(text) {
	return String(text ?? "").replace(EMOTION_TAG_RE, "");
}

// Prefix text with its emotion tag, returning "[tag] text" trimmed. An empty or unknown tag is a no-op
// (the text is returned exactly as given, so an unset style sends a byte-identical chunk), as is empty
// text. Leading allowlisted tags are replaced rather than stacked, so applying a tag twice (or switching
// tags) never double-prefixes.
export function applyEmotionTag(text, tag) {
	const canonical = canonicalEmotionTag(tag);
	if (!canonical) return String(text ?? "");
	const cleanText = String(text ?? "").trim();
	if (!cleanText) return cleanText;
	const body = cleanText.replace(LEADING_EMOTION_TAG_RE, "").trim();
	return body ? `[${canonical}] ${body}` : "";
}

// Replay-cache key for a piece of speech text under an emotion tag: the same text under different tags
// keys differently (and an unknown tag keys like no tag), so wrong-emotion audio is never replayed.
export function speechCacheKey(text, tag, voiceKey = "") {
	return JSON.stringify([canonicalEmotionTag(tag), String(text ?? ""), String(voiceKey ?? "")]);
}

// Replay-cache voice key from the settings payload: the resolved TTS model plus "default" only when a
// cloned voice sample is enrolled on a non-turbo model, so changing either drops stale replays.
export function speechVoiceKey(current) {
	const rawModel = current && typeof current.ttsModel === "string" ? current.ttsModel.trim() : "";
	const model = rawModel || "chatterbox-turbo";
	const sample = current ? current.ttsVoiceSample : null;
	const voice = sample && sample.enrolled === true && model.toLowerCase() !== "chatterbox-turbo" ? "default" : "";
	return model + "|" + voice;
}

// Voice-style tag for a settings payload: emotion tags are a default-turbo-server feature, so with any
// other model the tag is suppressed (the original model would speak "[happy]" literally).
export function speechEmotionTag(current) {
	const rawModel = current && typeof current.ttsModel === "string" ? current.ttsModel.trim() : "";
	if (rawModel && rawModel.toLowerCase() !== "chatterbox-turbo") return "";
	return canonicalEmotionTag(current ? current.ttsEmotion : "");
}

// Text to read aloud. Code blocks are dropped entirely (including unclosed ones); link text is kept but
// destinations, bare URLs and HTML tags are dropped — that markup is what sounds like code when spoken;
// markdown marks are dropped, as are any
// allowlisted [emotion] tags in the reply itself (they are for the speech server, never to be spoken).
export function cleanForSpeech(text) {
	return stripEmotionTags(String(text ?? ""))
		.replace(/```[\s\S]*?(?:```|$)/g, " ")
		.replace(/^\s*\[[^\]]+\]:.*$/gm, " ")
		.replace(/!\[([^\]]*)\]\((?:[^()]|\([^()]*\))*\)/g, "$1")
		.replace(/\[([^\]]*)\]\((?:[^()]|\([^()]*\))*\)/g, "$1")
		.replace(/\[([^\]]+)\]\[[^\]]*\]/g, "$1")
		.replace(/<((?:https?:\/\/|www\.)[^>\s]+)>/g, " ")
		.replace(/https?:\/\/\S+/g, " ")
		.replace(/www\.\S+/g, " ")
		.replace(/<\/?[a-zA-Z][^>]*>/g, " ")
		.replace(/[*_`#>|]/g, "")
		.replace(/\s+/g, " ")
		.trim();
}

// Split cleaned speech text into <=limit-char chunks for the chunked TTS player: prefer the last sentence/
// clause boundary (. ! ? ; newline) at or before the limit (slicing just after it and any following spaces),
// else the last space before the limit, else a hard cut at the limit; slicing only ever advances an index,
// so chunks.join("") === input exactly, every chunk is non-empty, and empty/whitespace-only input gives [].
// A cut never separates a surrogate pair: if it would land between a high and a low surrogate, it moves back
// by one code unit (the pair starts the next chunk). Degenerate case limit<2: backing off would empty the
// chunk (the pair is the whole would-be chunk), so the pair is taken whole as one chunk exceeding the limit
// by 1 rather than emitting an empty or lone-surrogate chunk; the app limit is 1000, so this is test-only.
export function splitSpeechChunks(text, limit = 1000) {
	const input = String(text ?? "");
	if (!input.trim()) return [];
	const lim = Number.isFinite(limit) && limit > 0 ? Math.max(1, Math.floor(limit)) : 1000;
	const chunks = [];
	let start = 0;
	while (start < input.length) {
		if (input.length - start <= lim) {
			chunks.push(input.slice(start));
			break;
		}
		const endLimit = start + lim;
		let end = -1;
		for (let i = endLimit - 1; i >= start; i--) {
			if (".!?;\n".includes(input[i]) && input.slice(start, i + 1).trim()) {
				end = i + 1;
				while (end < endLimit && (input[end] === " " || input[end] === "\t")) end++;
				break;
			}
		}
		if (end < 0) {
			for (let i = endLimit - 1; i > start; i--) {
				if ((input[i] === " " || input[i] === "\t") && input.slice(start, i + 1).trim()) {
					end = i + 1;
					break;
				}
			}
		}
		if (end < 0) end = endLimit;
		if (end > start && end < input.length) {
			const before = input.charCodeAt(end - 1);
			const after = input.charCodeAt(end);
			if (before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff) {
				end = end - 1 > start ? end - 1 : end + 1; // move the cut back 1, unless that would empty the chunk
			}
		}
		chunks.push(input.slice(start, end));
		start = end;
	}
	return chunks;
}

// Auto-read: speaks a reply once, when it is new. The first reply seen in a chat is only recorded, so opening a
// chat does not read its history. Returns the new state and whether to speak the text now.
// state: { baseline: string | undefined }. text: the final assistant reply, or null when the run did not end in text.
export function autoReadStep(state, text) {
	if (text === null || text === undefined) return { state, speak: false };
	if (state.baseline === undefined) return { state: { baseline: text }, speak: false };
	if (text === state.baseline) return { state, speak: false };
	return { state: { baseline: text }, speak: true };
}

// Hands-free endpointing step: vadStep(state, rms, dtMs) -> { state, endpoint }, where state is { speechMs, silenceMs, armed }, rms at or above VAD_RMS_THRESHOLD adds dtMs to speechMs and resets silenceMs, speechMs reaching VAD_ARM_MS arms the state, and while armed rms below the threshold adds dtMs to silenceMs, with endpoint once silenceMs reaches VAD_SILENCE_MS (never before armed); the input state is not mutated.
export const VAD_RMS_THRESHOLD = 0.02;
export const VAD_ARM_MS = 250;
export const VAD_SILENCE_MS = 1200;
export const VAD_POLL_MS = 100;
export function vadStep(state, rms, dtMs) {
	const dt = Number.isFinite(dtMs) && dtMs > 0 ? dtMs : 0;
	const level = Number.isFinite(rms) && rms > 0 ? rms : 0;
	let speechMs = state?.speechMs ?? 0;
	let silenceMs = state?.silenceMs ?? 0;
	const wasArmed = state?.armed === true;
	if (level >= VAD_RMS_THRESHOLD) {
		speechMs += dt;
		silenceMs = 0;
	} else if (wasArmed) {
		silenceMs += dt;
	}
	const armed = wasArmed || speechMs >= VAD_ARM_MS;
	return { state: { speechMs, silenceMs, armed }, endpoint: armed && silenceMs >= VAD_SILENCE_MS };
}

// Mono 16-bit PCM WAV from float samples in [-1, 1]. Returns a Blob of type audio/wav.
export function encodeWav(samples, rate) {
	const view = new DataView(new ArrayBuffer(44 + samples.length * 2));
	const str = (offset, s) => {
		for (let i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i));
	};
	str(0, "RIFF");
	view.setUint32(4, 36 + samples.length * 2, true);
	str(8, "WAVE");
	str(12, "fmt ");
	view.setUint32(16, 16, true);
	view.setUint16(20, 1, true); // PCM
	view.setUint16(22, 1, true); // mono
	view.setUint32(24, rate, true);
	view.setUint32(28, rate * 2, true);
	view.setUint16(32, 2, true);
	view.setUint16(34, 16, true);
	str(36, "data");
	view.setUint32(40, samples.length * 2, true);
	for (let i = 0; i < samples.length; i++) {
		const s = Math.max(-1, Math.min(1, samples[i]));
		view.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
	}
	return new Blob([view], { type: "audio/wav" });
}
