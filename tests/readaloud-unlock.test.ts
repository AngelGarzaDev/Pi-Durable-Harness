// Read aloud autoplay fix (public/app.js): one reply element, unlocked by the click that turns Read aloud on
// or presses Read aloud, and a playback message only for a real autoplay block. Static checks of the source,
// in the style of tests/chat-stats.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const src = readFileSync(join(import.meta.dirname, "..", "public", "app.js"), "utf8");

function fnBody(name: string): string {
	const start = src.indexOf(`function ${name}(`);
	assert.ok(start >= 0, `${name} exists in public/app.js`);
	const next = src.indexOf("\nfunction ", start + 1);
	return src.slice(start, next < 0 ? undefined : next);
}

test("unlockAudio plays a silent clip on one element and restores it", () => {
	const body = fnBody("unlockAudio");
	assert.match(body, /replyEl\.src = silentUrl;/, "unlock loads the silent clip, never a reply URL");
	assert.match(body, /replyEl\.muted = true;/, "unlock is muted");
	assert.match(body, /replyEl\.play\(\)/, "unlock calls play()");
	assert.match(body, /if \(replyEl && !replyEl\.paused\) return;/, "a playing reply is never interrupted");
	assert.match(body, /if \(replyEl\.src !== silentUrl\) return;/, "done only touches the element while it holds the silent clip");
	assert.match(body, /replyEl\.pause\(\);\s*replyEl\.currentTime = 0;\s*replyEl\.muted = false;/, "done pauses, rewinds and unmutes");
	assert.match(body, /p\.then\(done, done\)/, "both play() outcomes run done");
});

test("the Read aloud button and the checkbox both unlock audio on the click", () => {
	assert.match(src, /readAloud\.onchange = \(\) => \{\s*unlockAudio\(\);/, "checkbox change unlocks");
	assert.match(src, /b\.onclick = \(\) => \{\s*unlockAudio\(\);\s*speakText\(text\);\s*\};/, "Read aloud button unlocks before speaking");
});

test("playWav reuses the unlocked element and only NotAllowedError shows the blocked message", () => {
	const body = fnBody("playWav");
	assert.match(body, /audioEl = replyEl;/, "reply plays through the unlocked element");
	assert.match(body, /audioEl\.src = audioUrl;/, "reply sets its own blob URL on that element");
	assert.match(body, /e\.name === "NotAllowedError"/, "only a real autoplay block gets the message");
	assert.doesNotMatch(body, /new Audio\(audioUrl\)/, "no new element per reply");
});

test("stopSpeech keeps the shared element", () => {
	assert.doesNotMatch(fnBody("stopSpeech"), /audioEl = null/);
});
