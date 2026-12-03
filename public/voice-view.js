// Voice helpers for the browser: text prepared for speech, the auto-read decision, and WAV encoding for recorded
// clips. Pure functions, so tests can load this file without a browser (see tests/voice-view.test.ts).

// Text to read aloud. Code blocks are replaced by a short note; markdown marks are dropped.
export function cleanForSpeech(text) {
	return String(text ?? "")
		.replace(/```[\s\S]*?```/g, " code omitted ")
		.replace(/[*_`#>|]/g, "")
		.replace(/\s+/g, " ")
		.trim();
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
