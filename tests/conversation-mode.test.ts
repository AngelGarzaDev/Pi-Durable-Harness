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

// FLIP (conversation dead-end fix, Card 1): playback/TTS no longer refuse listening. startListening
// now stops speech and retires the outstanding TTS (barge-in at entry too) and proceeds to
// getUserMedia; the micStop/convoStarting, sttPending, disconnected and media-devices guards stay.
test("startListening keeps the mic/STT/socket guards before getUserMedia and retires speech instead of refusing for playback/TTS", () => {
	const body = segment("async function startListening() {", "convoBtn.onclick = async () => {");
	const gumAt = body.indexOf("navigator.mediaDevices.getUserMedia({ audio: true })");
	assert.ok(gumAt >= 0, "startListening calls getUserMedia");
	for (const guard of [
		"if (micStop || convoStarting) return false;",
		"if (sttPending) {",
		'if (!ws || ws.readyState !== WebSocket.OPEN) {',
		"if (!navigator.mediaDevices?.getUserMedia",
	]) {
		const at = body.indexOf(guard);
		assert.ok(at >= 0 && at < gumAt, `guard comes before getUserMedia: ${guard}`);
	}
	assert.doesNotMatch(body, /\bvoiceBusy\b/, "the overloaded busy flag is gone (split into sttPending/ttsPending)");
	assert.match(body, /if\s*\(sttPending\)\s*\{\s*setVoiceMsg\("Still transcribing the previous recording\u2026"\);\s*return false;\s*\}/, "listening during an STT wait is still refused");
	assert.doesNotMatch(body, /setVoiceMsg\("Still reading the previous reply\u2026"\)/, "playing/pending speech no longer refuses with the still-reading message (no dead end)");
	const retireAt = body.indexOf("retirePendingSpeech();");
	assert.ok(retireAt >= 0 && retireAt < gumAt, "retirePendingSpeech() runs before getUserMedia");
	assert.match(body, /if\s*\(\(replyEl && !replyEl\.paused\) \|\| ttsPending \|\| ttsLate\) \{\s*stopSpeech\(\);\s*retirePendingSpeech\(\);\s*\}/, "playing or pending/late speech is stopped and retired (barge-in), then listening proceeds");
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

// FLIP (conversation dead-end fix, Card 1): a pending/retired-speech refusal no longer exits
// Conversation — any still-pending request is retired first (so its eventual audio/error reaches
// consumeRetiredSpeech via the retired branches instead of playing on the normal path and stranding
// the stash), the reply is stashed as deferredAutoText, phase stays thinking, and
// consumeRetiredSpeech replays it when the retired response is consumed.
test("maybeReadAloud auto-reads only while Conversation is on (convoOn), defers on pending/retired speech, and voiceOn hides #convo unless both services are on", () => {
	const maybe = fnBody("maybeReadAloud");
	assert.match(maybe, /step\.speak\s*&&\s*convoOn\s*&&\s*convoPhase\s*===\s*"thinking"\s*&&\s*document\.documentElement\.classList\.contains\("tts-on"\)/, "auto-read speaks only a conversation turn's reply (thinking phase) — never over a live recording");
	assert.doesNotMatch(maybe, /readAloud\.checked/, "maybeReadAloud no longer reads the removed checkbox");
	assert.doesNotMatch(maybe, /readaloud/, "maybeReadAloud has no #readaloud reference left");
	assert.match(maybe, /if\s*\(!started\)\s*\{\s*if\s*\(\(ttsPending \|\| retiredTtsGen !== null\) && convoOn\) \{[\s\S]*?retirePendingSpeech\(\);\s*deferredAutoText\s*=\s*text;[\s\S]*?convoPhase\s*=\s*"thinking";/, "a pending/retired-only refusal retires the outstanding speech BEFORE stashing the reply (so a merely pending manual TTS reaches consumeRetiredSpeech via the retired path) and keeps the thinking phase instead of exiting");
	const retireCallAt = maybe.indexOf("retirePendingSpeech();");
	const stashAt = maybe.indexOf("deferredAutoText = text;");
	assert.ok(retireCallAt >= 0 && stashAt > retireCallAt, "retirePendingSpeech() precedes the deferredAutoText stash in maybeReadAloud");
	assert.match(maybe, /\}\s*else\s*\{\s*exitConversation\("Conversation stopped: the reply could not be read aloud\."\);/, "any other refusal (ws closed, send failure) still exits Conversation");
	const consume = fnBody("consumeRetiredSpeech");
	assert.match(consume, /retiredTtsGen\s*=\s*null;[\s\S]*?ttsLate\s*=\s*false;[\s\S]*?pendingText\s*=\s*null;/, "consuming a retired response clears the retired/late state");
	assert.match(consume, /if\s*\(deferred && convoOn && convoPhase\s*===\s*"thinking"\)\s*\{\s*convoPhase\s*=\s*"speak-waiting";[\s\S]*?speakText\(deferred, true\)/, "a deferred reply replays (speak-waiting + speakText) when the retired response is consumed while still thinking");
	const voice = fnBody("voiceOn");
	assert.match(voice, /convoBtn\.hidden\s*=\s*!\s*\(ttsAvailable\s*===\s*true\s*&&\s*sttAvailable\s*===\s*true\);/, "convoBtn.hidden uses the both-services predicate");
});

// FLIP (conversation dead-end fix, Card 1): exitConversation no longer inlines the retire — it calls
// retirePendingSpeech(), whose body is pinned below (timer cleared, pending marked late with the
// send generation snapshotted, pendingText kept so late audio is cached, never played).
test("settle/advance/exit wiring: onended advances, failures and the watchdog exit, and exit retires a pending speak via retirePendingSpeech", () => {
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
	assert.match(exit, /if\s*\(wasOn\)\s*retirePendingSpeech\(\);/, "exitConversation retires a pending speak through the retirePendingSpeech helper");
	assert.match(exit, /deferredAutoText\s*=\s*null;/, "exitConversation clears any stashed deferred auto-read");
	const retire = fnBody("retirePendingSpeech");
	assert.match(retire, /if\s*\(!ttsPending && !\(ttsLate && pendingText\)\) return;/, "retirePendingSpeech is a safe no-op when nothing is outstanding (neither pending nor late-with-text)");
	assert.match(retire, /if\s*\(ttsTimer\)\s*clearTimeout\(ttsTimer\);\s*ttsTimer\s*=\s*null;\s*ttsPending\s*=\s*false;\s*ttsLate\s*=\s*true;/, "retirePendingSpeech clears the watchdog timer and marks the outstanding request late");
	assert.match(retire, /retiredTtsGen\s*=\s*ttsGen;/, "retirePendingSpeech snapshots the send generation so consumption is unambiguous");
	assert.doesNotMatch(retire, /pendingText\s*=\s*null/, "retirePendingSpeech keeps pendingText so the late response can be cached/consumed under it");
	const finishWait = fnBody("finishVoiceWait");
	assert.match(finishWait, /ttsPending\s*=\s*false;/, "finishVoiceWait finishes the TTS wait");
	assert.doesNotMatch(finishWait, /sttPending\s*=/, "finishVoiceWait is TTS-only and never assigns sttPending (a retired TTS response cannot clear a new STT wait)");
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
	// FLIP (conversation dead-end fix, Card 1): the blanket ">=3 exitConversation() in the voice segment"
	// pin is replaced by per-branch asserts — retired branches must NOT exit, the others still do.
	const retiredAudioAt = voiceErr.indexOf("if (retired) {");
	assert.ok(retiredAudioAt >= 0, "the retired voice-audio branch exists");
	const retiredAudio = voiceErr.slice(retiredAudioAt, voiceErr.indexOf("finishVoiceWait();", retiredAudioAt));
	assert.match(retiredAudio, /cachedSpeech\s*=\s*\{ text: lateText, bytes \}/, "retired late audio is cached under pendingText (lateText) as before");
	assert.match(retiredAudio, /if\s*\(!convoOn\)\s*setVoiceMsg\("Audio is ready \u2014 click Read aloud again to play it\."\);/, "the audio-ready message is kept only when Conversation is off (no phase-message overwrite when on)");
	assert.match(retiredAudio, /consumeRetiredSpeech\(\);/, "retired late audio is consumed via consumeRetiredSpeech");
	assert.doesNotMatch(retiredAudio, /exitConversation\(\)/, "retired late audio never exits Conversation");
	const lateAudioAt = voiceErr.indexOf("if (late && pendingText) {");
	const lateAudio = voiceErr.slice(lateAudioAt, voiceErr.indexOf("playWav(msg.audio, text)", lateAudioAt));
	assert.match(lateAudio, /if\s*\(convoOn\)\s*exitConversation\(\);/, "non-retired watchdog-late audio still exits Conversation (existing behavior kept)");
	const retiredErrAt = voiceErr.indexOf('msg.type === "error" && retiredTtsGen');
	const sttErrAt = voiceErr.indexOf('msg.type === "error" && sttPending', retiredErrAt);
	assert.ok(retiredErrAt >= 0 && sttErrAt > retiredErrAt, "the retired error branch comes before the sttPending error branch");
	const retiredErr = voiceErr.slice(retiredErrAt, sttErrAt);
	assert.match(retiredErr, /consumeRetiredSpeech\(\);/, "a retired-outstanding error is consumed via consumeRetiredSpeech");
	assert.doesNotMatch(retiredErr, /exitConversation\(\)/, "a retired-outstanding error never exits Conversation");
	assert.doesNotMatch(retiredErr, /sttPending\s*=\s*false/, "a retired-outstanding error never clears a new turn's STT wait");
	const ttsErrAt = voiceErr.indexOf('msg.type === "error" && ttsPending', sttErrAt);
	const sttErr = voiceErr.slice(sttErrAt, ttsErrAt);
	assert.match(sttErr, /sttPending\s*=\s*false;/, "the STT error branch clears sttPending");
	assert.match(sttErr, /if\s*\(convoOn\)\s*exitConversation\(\);/, "the STT error branch still exits Conversation");
	const ttsErr = voiceErr.slice(ttsErrAt, voiceErr.indexOf('msg.type === "error" && ttsLate', ttsErrAt));
	assert.match(ttsErr, /finishVoiceWait\(\);/, "a pending-TTS error still finishes the TTS wait (the old voiceBusy branch, split by wait kind)");
	assert.match(ttsErr, /if\s*\(convoOn\)\s*exitConversation\(\);/, "the pending-TTS error branch still exits Conversation");
	const reset = fnBody("resetWorkingTimer");
	assert.ok(reset.includes("exitConversation();"), "a conversation change (resetWorkingTimer) exits Conversation");
});
