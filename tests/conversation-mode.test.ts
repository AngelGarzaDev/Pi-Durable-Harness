// Conversation mode (public/app.js): one #convo toggle in the composer bar replaced the old #mic button
// and the #readaloud checkbox. Pressing it listens, sends the transcript as a follow-up, speaks the reply
// and listens again; barge-in, playback/TTS failures, the watchdog, socket close and chat changes exit it.
// Static checks of the source, in the style of tests/readaloud-unlock.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const html = readFileSync(join(import.meta.dirname, "..", "public", "index.html"), "utf8");
const css = readFileSync(join(import.meta.dirname, "..", "public", "app.css"), "utf8");
const src = readFileSync(join(import.meta.dirname, "..", "public", "app.js"), "utf8");

function fnBody(name: string): string {
	const start = src.indexOf(`function ${name}(`);
	assert.ok(start >= 0, `${name} exists in public/app.js`);
	const next = src.indexOf("\nfunction ", start + 1);
	return src.slice(start, next < 0 ? undefined : next);
}

function segment(from: string, to: string): string {
	const start = src.indexOf(from);
	assert.ok(start >= 0, `${from} is in app.js`);
	const end = src.indexOf(to, start);
	assert.ok(end > start, `${from} is followed by ${to}`);
	return src.slice(start, end);
}

test("Conversation mode replaced #mic and #readaloud: no leftovers, #convo exactly once in the composer bar", () => {
	for (const [label, text] of [["index.html", html], ["app.js", src]] as const) {
		assert.doesNotMatch(text, /id="mic"/, `no #mic left in ${label}`);
		assert.doesNotMatch(text, /id="readaloud"/, `no #readaloud left in ${label}`);
		assert.doesNotMatch(text, /pdw\.readaloud/, `no pdw.readaloud left in ${label}`);
		assert.doesNotMatch(text, /\bmicBtn\b/, `no micBtn left in ${label}`);
		assert.doesNotMatch(text, /readAloud/, `no readAloud left in ${label}`);
	}
	assert.equal([...html.matchAll(/id="convo"/g)].length, 1, "#convo appears exactly once in index.html");
	const barStart = html.indexOf('<form id="f"');
	const convoAt = html.indexOf('id="convo"');
	assert.ok(barStart >= 0 && convoAt > barStart && convoAt < html.indexOf("</form>", barStart), "#convo sits in the composer bar");
	assert.match(src, /const convoBtn = document\.getElementById\("convo"\);/, "app.js reads #convo as convoBtn");
});

test("the #convo CSS gate needs both voice services; the old #mic gate rule is gone", () => {
	assert.match(css, /html:not\(\.tts-on\)\s+#convo,\s*html:not\(\.stt-on\)\s+#convo\s*\{\s*display:\s*none;\s*\}/, "both-gates rule hides #convo unless TTS and STT are both on");
	assert.doesNotMatch(css, /html:not\(\.stt-on\)\s+#mic/, "the old html:not(.stt-on) #mic rule is gone");
	assert.doesNotMatch(css, /#mic\b/, "no #mic rule remains in app.css");
});

test("convoBtn.onclick order: micStop stop-first, then speaking barge-in, then convoOn exit, then the unlock+listen entry", () => {
	const handler = segment("convoBtn.onclick = async () => {", "\nfunction refreshConvoBtn()");
	assert.match(handler, /convoBtn\.onclick\s*=\s*async\s*\(\)\s*=>\s*\{\s*if\s*\(micStop\)\s+return\s+micStop\(\);/, "micStop returns as the toggle's literal first statement");
	const stopAt = handler.indexOf("if (micStop) return micStop();");
	const speakAt = handler.indexOf('convoPhase === "speaking"');
	const exitAt = handler.indexOf("if (convoOn) { exitConversation(); return; }");
	const unlockAt = handler.indexOf("unlockAudio();");
	const entryListenAt = handler.indexOf("startListening()", unlockAt);
	assert.ok(stopAt >= 0 && speakAt > stopAt && exitAt > speakAt && unlockAt > exitAt && entryListenAt > unlockAt, "micStop, then barge-in, then exit, then unlockAudio() before the entry startListening()");
	const barge = handler.slice(speakAt, exitAt);
	assert.match(barge, /convoGen\+\+;/, "barge-in bumps convoGen to invalidate the playback continuation");
	assert.match(barge, /stopSpeech\(\);/, "barge-in stops the current speech");
	assert.match(barge, /await\s+startListening\(\);/, "barge-in listens again");
	assert.match(handler, /if\s*\(convoOn\)\s*\{\s*exitConversation\(\);\s*return;\s*\}(?:\s|\/\/[^\n]*)+if\s*\(document\.body\.classList\.contains\("busy"\)\)\s*\{\s*setVoiceMsg\("The assistant is still working[^"]*"\);\s*return;\s*\}\s*unlockAudio\(\);\s*const started\s*=\s*await\s+startListening\(\);/, "the entry branch exits when already on, refuses while the model is busy, otherwise unlocks audio before startListening()");
});

test("startListening refuses (before getUserMedia) while recording, playing, awaiting TTS, transcribing or disconnected", () => {
	const body = segment("async function startListening() {", "convoBtn.onclick = async () => {");
	const gumAt = body.indexOf("navigator.mediaDevices.getUserMedia({ audio: true })");
	assert.ok(gumAt >= 0, "startListening calls getUserMedia");
	for (const guard of [
		"if (micStop || convoStarting) return false;",
		"if (replyEl && !replyEl.paused) {",
		"if (ttsPending || ttsLate) {",
		"if (voiceBusy) {",
		'if (!ws || ws.readyState !== WebSocket.OPEN) {',
	]) {
		const at = body.indexOf(guard);
		assert.ok(at >= 0 && at < gumAt, `guard comes before getUserMedia: ${guard}`);
	}
	assert.match(body, /if\s*\(ttsPending\s*\|\|\s*ttsLate\)\s*\{\s*setVoiceMsg\("Still reading the previous reply\u2026"\);\s*return false;\s*\}/, "listening during TTS is refused with the still-reading message");
	assert.match(body, /convoOn\s*=\s*true;\s*convoPhase\s*=\s*"listening";/, "a successful start switches Conversation on in the listening phase");
});

test("the voice-text handler in the transcribing phase re-listens on an empty transcript, or sends a follow-up", () => {
	const vt = segment('msg.type === "voice-text"', 'msg.type === "voice-audio"');
	assert.match(vt, /convoOn\s*&&\s*convoPhase\s*===\s*"transcribing"/, "the Conversation branch keys on the transcribing phase");
	assert.ok(vt.includes('setVoiceMsg("Didn\'t catch that \u2014 listening again. Click Conversation to stop.");'), "an empty transcript gets the re-listen message");
	assert.match(vt, /convoPhase\s*=\s*"listening";[\s\S]*?startListening\(\)\.then\(\(started\)\s*=>\s*\{[^}]*exitConversation\(\);/, "the empty branch goes back to listening and exits if that fails");
	assert.match(vt, /input\.value\s*=\s*msg\.text;\s*growInput\(\);\s*convoPhase\s*=\s*"thinking";[\s\S]*?send\("followUp"\);/, "a non-empty transcript fills the input, enters thinking and sends followUp");
	assert.ok(vt.includes('send("followUp")'), "the transcript is sent as a followUp");
});

test("maybeReadAloud auto-reads only while Conversation is on (convoOn), and voiceOn hides #convo unless both services are on", () => {
	const maybe = fnBody("maybeReadAloud");
	assert.match(maybe, /step\.speak\s*&&\s*convoOn\s*&&\s*convoPhase\s*===\s*"thinking"\s*&&\s*document\.documentElement\.classList\.contains\("tts-on"\)/, "auto-read speaks only a conversation turn's reply (thinking phase) — never over a live recording");
	assert.doesNotMatch(maybe, /readAloud\.checked/, "maybeReadAloud no longer reads the removed checkbox");
	assert.doesNotMatch(maybe, /readaloud/, "maybeReadAloud has no #readaloud reference left");
	const voice = fnBody("voiceOn");
	assert.match(voice, /convoBtn\.hidden\s*=\s*!\s*\(ttsAvailable\s*===\s*true\s*&&\s*sttAvailable\s*===\s*true\);/, "convoBtn.hidden uses the both-services predicate");
});

test("settle/advance/exit wiring: onended advances, failures and the watchdog exit, and exit retires a pending speak as late audio", () => {
	const playBytes = fnBody("playBytes");
	assert.match(playBytes, /audioEl\.onended\s*=\s*\(\)\s*=>\s*\{[\s\S]*?advanceConversation\(\);/, "onended settles playback by advancing the conversation");
	assert.match(playBytes, /const report\s*=\s*\(msg\)\s*=>\s*\{[\s\S]*?setVoiceMsg\(msg\);\s*if\s*\(settleConversation\(\)\)\s*exitConversation\(\);/, "a playback failure report settles its generation and exits Conversation");
	const settle = fnBody("settleConversation");
	assert.match(settle, /if\s*\(convoSettledSeq\s*===\s*playSeq\)\s*return false;/, "settleConversation settles each playSeq generation exactly once");
	const advance = fnBody("advanceConversation");
	assert.match(advance, /if\s*\(!convoOn\s*\|\|\s*\(convoPhase\s*!==\s*"speaking"\s*&&\s*convoPhase\s*!==\s*"speak-waiting"\)\)\s*return;/, "advance only runs from a speaking phase while Conversation is on");
	assert.match(advance, /if\s*\(!settleConversation\(\)\)\s*return;/, "advance goes through settleConversation");
	assert.match(advance, /convoPhase\s*=\s*"listening";[\s\S]*?startListening\(\)\.then\(\(started\)\s*=>\s*\{[^}]*exitConversation\(\);/, "advance listens again and exits if that fails");
	const speak = fnBody("speakText");
	const watchdog = speak.slice(speak.indexOf("ttsTimer = setTimeout"), speak.indexOf("}, SPEAK_TIMEOUT_MS);"));
	assert.ok(watchdog.includes("exitConversation();"), "the speak watchdog exits Conversation");
	assert.match(watchdog, /ttsLate\s*=\s*true;/, "the speak watchdog marks the outstanding request late");
	const onclose = segment("ws.onclose = () => {", "ws.onmessage");
	assert.ok(onclose.includes("exitConversation();"), "ws.onclose exits Conversation");
	const open = segment('msg.type === "open"', 'msg.type === "chats"');
	assert.ok(open.includes("exitConversation();"), "opening a chat exits Conversation");
	const exit = fnBody("exitConversation");
	assert.match(exit, /if\s*\(wasOn\s*&&\s*ttsPending\)\s*\{[\s\S]*?clearTimeout\(ttsTimer\);[\s\S]*?ttsPending\s*=\s*false;\s*ttsLate\s*=\s*true;/, "exitConversation retires a pending speak as late audio (ttsLate) when ttsPending");
});

test("review fixes: no speaking over a recording, no entry while busy, prompt-cancel works, and every terminal exit is pinned", () => {
	const handler = segment("convoBtn.onclick = async () => {", "\nfunction refreshConvoBtn()");
	const cancelAt = handler.indexOf("if (convoStarting) { convoGen++; return; }");
	const speakAt = handler.indexOf('convoPhase === "speaking"');
	assert.ok(cancelAt > handler.indexOf("if (micStop) return micStop();") && speakAt > cancelAt, "a click during the permission prompt cancels the pending entry (gen bump) instead of being ignored");
	const start = segment("async function startListening() {", "convoBtn.onclick = async () => {");
	assert.doesNotMatch(start, /classList\.contains\("busy"\)/, "the busy guard is scoped to the entry click, not shared startListening (advance/barge-in/re-listen must not exit on a queued follow-up)");
	const handlerBusyAt = handler.indexOf('document.body.classList.contains("busy")');
	assert.ok(handlerBusyAt > handler.indexOf("if (convoOn) { exitConversation(); return; }") && handlerBusyAt < handler.indexOf("unlockAudio();"), "the entry branch refuses while the model is busy, before unlocking/listening, and stays off");
	assert.doesNotMatch(start, /convoPhase\s*=\s*"listening";\s*\/\/[^\n]*\ndiscardNextClip\s*=\s*false;/, "a successful start does not clear a pending discardNextClip before the exited recorder's onstop can consume it");
	assert.doesNotMatch(start, /convoOn\s*=\s*true;\s*convoPhase\s*=\s*"listening";\s*discardNextClip\s*=\s*false;/, "startListening success path leaves discardNextClip for rec.onstop to consume");
	assert.match(start, /if\s*\(discardNextClip\)\s*\{\s*discardNextClip\s*=\s*false;\s*return;\s*\}/, "rec.onstop consumes discardNextClip without decoding or sending");
	const decodeCatchAt = start.indexOf("This recording could not be decoded in this browser.");
	assert.ok(decodeCatchAt >= 0 && start.indexOf("exitConversation();", decodeCatchAt) > decodeCatchAt, "a decode failure while Conversation is on exits it");
	const playWav = fnBody("playWav");
	assert.match(playWav, /catch\s*\{[\s\S]*?if\s*\(settleConversation\(\)\)\s*exitConversation\(\);/, "the playWav decode catch settles and exits Conversation");
	const playBytes = fnBody("playBytes");
	assert.ok([...playBytes.matchAll(/if\s*\(settleConversation\(\)\)\s*exitConversation\(\);/g)].length >= 2, "both playBytes failure exits are wired (object-URL catch and failure report)");
	const voiceErr = segment('msg.type === "voice-audio"', 'msg.type === "error" && audioSaving');
	assert.ok([...voiceErr.matchAll(/exitConversation\(\);/g)].length >= 3, "late audio and both voice error branches exit Conversation");
	const reset = fnBody("resetWorkingTimer");
	assert.ok(reset.includes("exitConversation();"), "a conversation change (resetWorkingTimer) exits Conversation");
});
