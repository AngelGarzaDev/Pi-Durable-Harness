// Marker strip for spoken (voice) user messages. Pure functions, so tests can load this file without a browser.
// Mirrors VOICE_MARKER in src/voice/spoken-rule.ts (browser code cannot import src/).

export const VOICE_MARKER = "[Voice]\n";

// The text to show for a user message: a leading [Voice] marker line is never shown.
export function stripVoiceMarker(text) {
	return typeof text === "string" && text.startsWith(VOICE_MARKER) ? text.slice(VOICE_MARKER.length) : text;
}
