// V0-3 spoken-reply rule: the fixed instructions paragraph and the `[Voice]` marker
// helpers. The marker is `[Voice]` on its own first line, prepended by the server to
// the saved user entry when a chat.submit arrives with `spoken: true`; the browser
// strips it for display (public/views/spoken-view.js mirrors VOICE_MARKER there).
// SPOKEN_RULE is appended to the harness instructions unconditionally (see
// applySettings in src/agent/harness.ts), so the prompt is byte-identical before and
// after voice starts and provider prompt caching keeps working.

export const VOICE_MARKER = "[Voice]\n";

export const SPOKEN_RULE =
	"Voice replies: when the latest user message starts with the `[Voice]` marker on its own first line, that message was spoken aloud and your reply will be read aloud. Begin with one short sentence before any tool call, then keep the whole reply to usually one to three short sentences of plain spoken words: no Markdown, links, file paths or code, and write numbers and abbreviations the way they should be said aloud. Never read the `[Voice]` marker itself aloud. When a message has no `[Voice]` marker, reply in the normal formatting.";

export function hasVoiceMarker(text: string): boolean {
	return text.startsWith(VOICE_MARKER);
}

export function withVoiceMarker(text: string): string {
	return hasVoiceMarker(text) ? text : VOICE_MARKER + text;
}

export function stripVoiceMarker(text: string): string {
	return hasVoiceMarker(text) ? text.slice(VOICE_MARKER.length) : text;
}
