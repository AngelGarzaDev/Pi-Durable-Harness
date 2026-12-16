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
const readme = readFileSync(join(import.meta.dirname, "..", "README.md"), "utf8");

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

// FLIP (Conversation STOP trap): a recording tap now exits/discards via exitConversation instead of
// sending the turn via a bare micStop() return; VAD/60s direct micStop sends are unchanged (pinned below).
test("convoBtn.onclick order: recording-exit first, then convoStarting cancel, then speaking barge-in, then convoOn exit, then the unlock+listen entry", () => {
	const handler = segment("convoBtn.onclick = async () => {", "\nfunction refreshConvoBtn()");
	assert.match(handler, /convoBtn\.onclick\s*=\s*async\s*\(\)\s*=>\s*\{\s*if\s*\(micStop\)\s*\{\s*exitConversation\("Conversation stopped: the current recording was discarded\."\);\s*return;\s*\}/, "a recording tap exits/discards as the toggle's literal first statement");
	assert.doesNotMatch(handler, /if \(micStop\) return micStop\(\);/, "a recording tap no longer sends the turn via a bare micStop() return");
	const stopAt = handler.indexOf('if (micStop) { exitConversation("Conversation stopped: the current recording was discarded."); return; }');
	const cancelAt = handler.indexOf("if (convoStarting) { convoGen++; return; }");
	const speakAt = handler.indexOf('convoPhase === "speaking"');
	const exitAt = handler.indexOf("if (convoOn) { exitConversation(); return; }");
	const unlockAt = handler.indexOf("unlockAudio();");
	const entryListenAt = handler.indexOf("startListening()", unlockAt);
	assert.ok(stopAt >= 0 && cancelAt > stopAt && speakAt > cancelAt && exitAt > speakAt && unlockAt > exitAt && entryListenAt > unlockAt, "recording-exit, then convoStarting cancel, then barge-in, then exit, then unlockAudio() before the entry startListening()");
	const barge = handler.slice(speakAt, exitAt);
	assert.match(barge, /convoGen\+\+;/, "barge-in bumps convoGen to invalidate the playback continuation");
	assert.match(barge, /stopSpeech\(\);/, "barge-in stops the current speech");
	assert.match(barge, /await\s+startListening\(\);/, "barge-in listens again");
	assert.match(handler, /if\s*\(convoOn\)\s*\{\s*exitConversation\(\);\s*return;\s*\}(?:\s|\/\/[^\n]*)+if\s*\(document\.body\.classList\.contains\("busy"\)\)\s*\{\s*setVoiceMsg\("The assistant is still working[^"]*"\);\s*return;\s*\}\s*unlockAudio\(\);\s*const started\s*=\s*await\s+startListening\(\);/, "the entry branch exits when already on, refuses while the model is busy, otherwise unlocks audio before startListening()");
});

// FLIP (conversation dead-end fix, Card 1): playback/TTS no longer refuse listening. startListening
// now stops speech and retires the outstanding TTS (barge-in at entry too) and proceeds to
// getUserMedia; the micStop/convoStarting, sttPending, disconnected and media-devices guards stay.
// FLIP (hands-free mic, Card 2): the primary getUserMedia call is now the constrained one-liner
// below (bare { audio: true } survives only as the OverconstrainedError fallback, pinned separately).
test("startListening keeps the mic/STT/socket guards before getUserMedia and retires speech instead of refusing for playback/TTS", () => {
	const body = segment("async function startListening() {", "convoBtn.onclick = async () => {");
	const gumAt = body.indexOf("navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } })");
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
	// FLIP (thinking-strand recovery, Card 4): the replay now clears the grace timer and any recorded
	// pendingAutoText before leaving thinking, so the grace cannot also fire for the deferred reply.
	assert.match(consume, /if\s*\(deferred && convoOn && convoPhase\s*===\s*"thinking"\)\s*\{\s*clearConvoThinkingGrace\(\);[^\n]*\n\s*pendingAutoText\s*=\s*null;\s*convoPhase\s*=\s*"speak-waiting";[\s\S]*?speakText\(deferred, true\)/, "a deferred reply replays (grace cleared, speak-waiting + speakText) when the retired response is consumed while still thinking");
	const voice = fnBody("voiceOn");
	assert.match(voice, /convoBtn\.hidden\s*=\s*!\s*\(ttsAvailable\s*===\s*true\s*&&\s*sttAvailable\s*===\s*true\);/, "convoBtn.hidden uses the both-services predicate");
});

// FLIP (conversation dead-end fix, Card 1): exitConversation no longer inlines the retire — it calls
// retirePendingSpeech(), whose body is pinned below (timer cleared, pending marked late with the
// send generation snapshotted, pendingText kept so late audio is cached, never played).
test("settle/advance/exit wiring: onended advances, failures and the watchdog exit, and exit retires a pending speak via retirePendingSpeech", () => {
	// FLIP (chunked TTS player, Card 3): playBytes gained onEnded/onFailure options. A sequence chunk's
	// failure goes to failSpeechSequence (invalidate, then the same settle+exit); the no-option default
	// still settles+exits inline. Intermediate onended routes to advanceSpeechPlayback (no settle) and
	// only the final chunk's onended reaches advanceConversation.
	const playBytes = fnBody("playBytes");
	assert.match(playBytes, /audioEl\.onended\s*=\s*\(\)\s*=>\s*\{[\s\S]*?(?:options\.onEnded\(\)|advanceConversation\(\));/, "onended settles playback by advancing the conversation (via onEnded for sequence chunks, only the final chunk advances)");
	assert.match(playBytes, /const report\s*=\s*\(msg\)\s*=>\s*\{[\s\S]*?setVoiceMsg\(msg\);\s*if\s*\(options\.onFailure\)\s*options\.onFailure\(\);\s*else if\s*\(settleConversation\(\)\)\s*exitConversation\(\);/, "a playback failure report fails its sequence (onFailure) or, by default, settles its generation and exits Conversation");
	assert.match(fnBody("failSpeechSequence"), /invalidateSpeechSequence\(\);\s*if\s*\(settleConversation\(\)\)\s*exitConversation\(\);/, "failSpeechSequence invalidates the sequence, then settles (exactly once per playSeq) and exits Conversation");
	const advancePlayback = fnBody("advanceSpeechPlayback");
	assert.match(advancePlayback, /finishedIndex === state\.chunks\.length - 1\) \{\s*invalidateSpeechSequence\(\);\s*deadSpeechChunks = null;\s*advanceConversation\(\);/, "only the final chunk's onended advances Conversation");
	assert.doesNotMatch(advancePlayback.slice(0, advancePlayback.indexOf("finishedIndex === state.chunks.length")), /settleConversation|advanceConversation/, "intermediate onended never settles or advances Conversation");
	const settle = fnBody("settleConversation");
	assert.match(settle, /if\s*\(convoSettledSeq\s*===\s*playSeq\)\s*return false;/, "settleConversation settles each playSeq generation exactly once");
	const advance = fnBody("advanceConversation");
	// FLIP (thinking-strand recovery, Card 4): advanceConversation now also admits the thinking phase
	// for the grace timer's nothing-to-speak recovery, and skips settleConversation for that entry
	// only (there is no playback generation to settle); speaking/speak-waiting entries still settle.
	assert.match(advance, /if\s*\(!convoOn\s*\|\|\s*\(convoPhase\s*!==\s*"speaking"\s*&&\s*convoPhase\s*!==\s*"speak-waiting"\s*&&\s*convoPhase\s*!==\s*"thinking"\)\)\s*return;/, "advance only runs from a speaking/speak-waiting phase (plus the grace timer's thinking recovery) while Conversation is on");
	assert.match(advance, /if\s*\(convoPhase\s*!==\s*"thinking"\s*&&\s*!settleConversation\(\)\)\s*return;/, "advance goes through settleConversation for playback entries; the thinking recovery entry (no playback generation) skips it");
	assert.match(advance, /convoPhase\s*=\s*"listening";[\s\S]*?startListening\(\)\.then\(\(started\)\s*=>\s*\{[^}]*exitConversation\(\);/, "advance listens again and exits if that fails");
	// FLIP (chunked player, Card 3): the watchdog moved from speakText to sendSpeechChunk, re-armed
	// per chunk send (previous timer cleared first); expiry semantics are unchanged.
	const sendChunk = fnBody("sendSpeechChunk");
	const watchdog = sendChunk.slice(sendChunk.indexOf("ttsTimer = setTimeout"), sendChunk.indexOf("}, SPEAK_TIMEOUT_MS);"));
	assert.ok(watchdog.includes("exitConversation();"), "the per-chunk speak watchdog exits Conversation");
	assert.match(watchdog, /ttsLate\s*=\s*true;/, "the per-chunk speak watchdog marks the outstanding request late");
	assert.match(sendChunk, /if\s*\(ttsTimer\)\s*clearTimeout\(ttsTimer\);\s*ttsTimer\s*=\s*setTimeout/, "each chunk send re-arms the watchdog (previous timer cleared first)");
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
	// Review finding 2 (simple guard): while a retired outstanding snapshot exists, an unrelated
	// invalidation must not overwrite deadSpeechChunks (the retired sequence's chunk count) — retire
	// invalidates BEFORE setting retiredTtsGen, so its own invalidation still records the count.
	assert.match(fnBody("invalidateSpeechSequence"), /if \(retiredTtsGen === null\) deadSpeechChunks = speechSeqState\.chunks\.length;/, "invalidateSpeechSequence only overwrites deadSpeechChunks when no retired outstanding snapshot exists");
	const finishWait = fnBody("finishVoiceWait");
	assert.match(finishWait, /ttsPending\s*=\s*false;/, "finishVoiceWait finishes the TTS wait");
	assert.doesNotMatch(finishWait, /sttPending\s*=/, "finishVoiceWait is TTS-only and never assigns sttPending (a retired TTS response cannot clear a new STT wait)");
});

test("review fixes: no speaking over a recording, no entry while busy, prompt-cancel works, and every terminal exit is pinned", () => {
	const handler = segment("convoBtn.onclick = async () => {", "\nfunction refreshConvoBtn()");
	const cancelAt = handler.indexOf("if (convoStarting) { convoGen++; return; }");
	const speakAt = handler.indexOf('convoPhase === "speaking"');
	assert.ok(cancelAt > handler.indexOf('if (micStop) { exitConversation("Conversation stopped: the current recording was discarded."); return; }') && speakAt > cancelAt, "a click during the permission prompt cancels the pending entry (gen bump, after the recording-exit branch) instead of being ignored");
	const start = segment("async function startListening() {", "convoBtn.onclick = async () => {");
	assert.doesNotMatch(start, /classList\.contains\("busy"\)/, "the busy guard is scoped to the entry click, not shared startListening (advance/barge-in/re-listen must not exit on a queued follow-up)");
	const handlerBusyAt = handler.indexOf('document.body.classList.contains("busy")');
	assert.ok(handlerBusyAt > handler.indexOf("if (convoOn) { exitConversation(); return; }") && handlerBusyAt < handler.indexOf("unlockAudio();"), "the entry branch refuses while the model is busy, before unlocking/listening, and stays off");
	assert.doesNotMatch(start, /convoPhase\s*=\s*"listening";\s*\/\/[^\n]*\ndiscardNextClip\s*=\s*false;/, "a successful start does not clear a pending discardNextClip before the exited recorder's onstop can consume it");
	assert.doesNotMatch(start, /convoOn\s*=\s*true;\s*convoPhase\s*=\s*"listening";\s*discardNextClip\s*=\s*false;/, "startListening success path leaves discardNextClip for rec.onstop to consume");
	assert.match(start, /if\s*\(discardNextClip\)\s*\{\s*discardNextClip\s*=\s*false;\s*return;\s*\}/, "rec.onstop consumes discardNextClip without decoding or sending");
	const decodeCatchAt = start.indexOf("This recording could not be decoded in this browser.");
	assert.ok(decodeCatchAt >= 0 && start.indexOf("exitConversation();", decodeCatchAt) > decodeCatchAt, "a decode failure while Conversation is on exits it");
	// FLIP (chunked player, Card 3): playWav is gone; a chunk's decode catch in handleSpeechAudio sets
	// the same cannot-play message and fails the sequence, which settles+exits exactly as playWav did.
	const chunkAudio = fnBody("handleSpeechAudio");
	assert.doesNotMatch(src, /function playWav[(]/, "the single-clip playWav wrapper is replaced by the chunk player");
	assert.match(chunkAudio, /catch\s*\{[\s\S]*?setVoiceMsg\("The speech server returned audio this browser could not play\."\);[\s\S]*?failSpeechSequence\(state\);/, "the chunk decode catch sets the cannot-play message and fails the sequence");
	assert.match(fnBody("failSpeechSequence"), /invalidateSpeechSequence\(\);\s*if\s*\(settleConversation\(\)\)\s*exitConversation\(\);/, "the chunk decode failure settles and exits Conversation via failSpeechSequence");
	const playBytes = fnBody("playBytes");
	assert.ok([...playBytes.matchAll(/if\s*\(settleConversation\(\)\)\s*exitConversation\(\);/g)].length >= 2, "both playBytes failure exits are wired (object-URL catch and failure report)");
	const voiceErr = segment('msg.type === "voice-audio"', 'msg.type === "error") && audioSaving');
	// FLIP (conversation dead-end fix, Card 1): the blanket ">=3 exitConversation() in the voice segment"
	// pin is replaced by per-branch asserts — retired branches must NOT exit, the others still do.
	const retiredAudioAt = voiceErr.indexOf("if (retired) {");
	assert.ok(retiredAudioAt >= 0, "the retired voice-audio branch exists");
	const retiredAudio = voiceErr.slice(retiredAudioAt, voiceErr.indexOf("finishVoiceWait();", retiredAudioAt));
	// FLIP (chunked player, Card 3): the cache shape is {text, bytes[]} and a retired chunk is cached
	// only when the dead sequence had exactly one chunk (a complete sequence); multi-chunk retired
	// audio is discarded (never a partial cache), and the audio-ready message follows the same guard.
	assert.match(retiredAudio, /retiredChunks === 1 && lateText\) cachedSpeech\s*=\s*\{ text: lateText, bytes: \[bytes\] \}/, "retired late audio from a single-chunk sequence is cached under pendingText (lateText) as before, in the bytes[] shape");
	assert.match(retiredAudio, /if\s*\(!convoOn && retiredChunks === 1\)\s*setVoiceMsg\("Audio is ready \u2014 click Read aloud again to play it\."\);/, "the audio-ready message is kept only when Conversation is off and the retired sequence was single-chunk (no phase-message overwrite when on)");
	assert.match(retiredAudio, /consumeRetiredSpeech\(\);/, "retired late audio is consumed via consumeRetiredSpeech");
	assert.doesNotMatch(retiredAudio, /exitConversation\(\)/, "retired late audio never exits Conversation");
	const lateAudioAt = voiceErr.indexOf("if (late && pendingText) {");
	// FLIP (chunked player, Card 3): the normal branch now calls handleSpeechAudio instead of playWav.
	const lateAudio = voiceErr.slice(lateAudioAt, voiceErr.indexOf("handleSpeechAudio(msg.audio)", lateAudioAt));
	assert.match(lateAudio, /lateChunks === 1\) \{\s*cachedSpeech\s*=\s*\{ text: lateText, bytes: \[bytes\] \}/, "watchdog-late audio from a single-chunk sequence is cached (bytes[] shape) as before; a multi-chunk late chunk is discarded, never a partial cache");
	assert.match(lateAudio, /if\s*\(convoOn\)\s*exitConversation\(\);/, "non-retired watchdog-late audio still exits Conversation (existing behavior kept)");
	const retiredErrAt = voiceErr.indexOf('msg.type === "error") && retiredTtsGen');
	const sttErrAt = voiceErr.indexOf('msg.type === "error") && sttPending', retiredErrAt);
	assert.ok(retiredErrAt >= 0 && sttErrAt > retiredErrAt, "the retired error branch comes before the sttPending error branch");
	const retiredErr = voiceErr.slice(retiredErrAt, sttErrAt);
	assert.match(retiredErr, /consumeRetiredSpeech\(\);/, "a retired-outstanding error is consumed via consumeRetiredSpeech");
	assert.doesNotMatch(retiredErr, /exitConversation\(\)/, "a retired-outstanding error never exits Conversation");
	assert.doesNotMatch(retiredErr, /sttPending\s*=\s*false/, "a retired-outstanding error never clears a new turn's STT wait");
	const ttsErrAt = voiceErr.indexOf('msg.type === "error") && ttsPending', sttErrAt);
	const sttErr = voiceErr.slice(sttErrAt, ttsErrAt);
	assert.match(sttErr, /sttPending\s*=\s*false;/, "the STT error branch clears sttPending");
	assert.match(sttErr, /if\s*\(convoOn\)\s*exitConversation\(\);/, "the STT error branch still exits Conversation");
	const ttsErr = voiceErr.slice(ttsErrAt, voiceErr.indexOf('msg.type === "error") && ttsLate', ttsErrAt));
	assert.match(ttsErr, /finishVoiceWait\(\);/, "a pending-TTS error still finishes the TTS wait (the old voiceBusy branch, split by wait kind)");
	assert.match(ttsErr, /if\s*\(convoOn\)\s*exitConversation\(\);/, "the pending-TTS error branch still exits Conversation");
	const reset = fnBody("resetWorkingTimer");
	assert.ok(reset.includes("exitConversation();"), "a conversation change (resetWorkingTimer) exits Conversation");
});

// Card 2: constrained getUserMedia with a single bare fallback on OverconstrainedError only; other
// errors keep the refused-message/exit flow. The mediaDevices guard stays in place, but on a
// non-secure origin its message names the origin and the HTTPS/localhost requirement.
test("startListening constraints, OverconstrainedError fallback once, other errors unchanged, and the insecure-origin message", () => {
	const body = segment("async function startListening() {", "convoBtn.onclick = async () => {");
	const primary = "navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } })";
	const primaryAt = body.indexOf(primary);
	assert.ok(primaryAt >= 0, "getUserMedia asks for one channel with echo cancellation, noise suppression and auto gain");
	assert.match(body, /catch \(e\) \{\s*if \(!e \|\| e\.name !== "OverconstrainedError"\) throw e;\s*stream = await navigator\.mediaDevices\.getUserMedia\(\{ audio: true \}\);/, "only OverconstrainedError falls back (once) to bare { audio: true }; anything else is rethrown");
	const fallbackAt = body.indexOf("navigator.mediaDevices.getUserMedia({ audio: true })");
	assert.ok(fallbackAt > primaryAt, "the bare fallback runs only after the constrained attempt");
	assert.equal([...body.matchAll(/getUserMedia\(\{ audio: true \}\)/g)].length, 1, "the bare fallback appears exactly once");
	const refusedAt = body.indexOf('setVoiceMsg("Microphone access was refused.");');
	assert.ok(refusedAt > fallbackAt, "other getUserMedia errors reach the existing refused flow");
	assert.match(body.slice(refusedAt), /if \(convoOn\) exitConversation\(\);\s*return false;/, "a refused microphone still exits Conversation and returns false");
	const guardAt = body.indexOf("if (!navigator.mediaDevices?.getUserMedia");
	assert.ok(guardAt >= 0 && guardAt < primaryAt, "the mediaDevices guard still sits before getUserMedia");
	assert.match(body, /!window\.isSecureContext[\s\S]*?Recording needs HTTPS or localhost[\s\S]*?window\.location\.origin/, "on a non-secure origin the guard message names the origin and says recording needs HTTPS or localhost");
	assert.match(body, /: "This browser cannot record audio\."\);/, "in a secure context the guard keeps today's cannot-record message");
});

// Card 2: hands-free endpointing. The VAD poll starts after rec.start(), computes RMS from a
// 1024-point AnalyserNode every VAD_POLL_MS, never counts a non-running AudioContext toward an
// endpoint, endpoints only through the existing micStop(), and cleans up exactly once via stopVad
// from both micStop and rec.onstop. The button's recording tap now exits/discards instead of sending,
// while VAD endpointing and the 60s cap still send via direct micStop() calls, unchanged.
test("startListening VAD poll wiring: start after rec.start(), suspended never counts, endpoint via micStop, exactly-once cleanup in both stop paths", () => {
	const body = segment("async function startListening() {", "convoBtn.onclick = async () => {");
	// FLIP (chunked player, Card 3): splitSpeechChunks joined the same voice-view import; the VAD pins are unchanged.
	// PR7-2 flip (same-strength): view modules moved to public/views/; app.js spec is ./views/<name>.js.
	assert.match(src, /import \{ cleanForSpeech, autoReadStep, encodeWav, splitSpeechChunks, vadStep, VAD_POLL_MS \} from "\.\/views\/voice-view\.js";/, "app.js imports the pure vadStep and poll constant (plus splitSpeechChunks for the chunk player)");
	const recStartAt = body.indexOf("rec.start();");
	const startVadAt = body.indexOf("startVad();");
	assert.ok(recStartAt >= 0 && startVadAt > recStartAt, "the VAD poll starts after rec.start()");
	assert.match(body, /vadCtx = new AudioContext\(\);/, "VAD creates its own AudioContext");
	assert.match(body, /vadCtx\.createMediaStreamSource\(stream\)/, "VAD taps the recording stream");
	assert.match(body, /vadCtx\.createAnalyser\(\);[\s\S]*?vadAnalyser\.fftSize = 1024;/, "the analyser uses fftSize 1024");
	assert.match(body, /vadSource\.connect\(vadAnalyser\);/, "the stream source connects into the analyser");
	assert.match(body, /vadTimer = setInterval\(/, "RMS polling is on an interval");
	assert.match(body, /\}, VAD_POLL_MS\);/, "the poll interval is VAD_POLL_MS (100ms)");
	assert.match(body, /vadAnalyser\.getFloatTimeDomainData\(samples\);/, "each tick reads float time-domain samples");
	assert.match(body, /const rms = Math\.sqrt\(sum \/ samples\.length\);/, "each tick computes RMS over the samples");
	assert.match(body, /const step = vadStep\(vadState, rms, VAD_POLL_MS\);[\s\S]*?vadState = step\.state;/, "each tick feeds vadStep and keeps its returned state");
	assert.match(body, /if \(step\.endpoint\) micStop\(\);/, "an endpoint stops through the existing micStop() directly, so VAD silence still sends (unlike the button's recording tap, which now exits/discards)");
	const runningAt = body.indexOf('vadCtx.state !== "running"');
	const floatAt = body.indexOf("vadAnalyser.getFloatTimeDomainData(samples);");
	const vadStepAt = body.indexOf("vadStep(vadState, rms, VAD_POLL_MS)");
	assert.ok(runningAt >= 0 && runningAt < floatAt && floatAt < vadStepAt, "the not-running guard comes before sampling/vadStep, so a suspended context's silence never counts toward an endpoint");
	assert.match(body, /if \(vadStopped \|\| gen !== convoGen \|\| micStop !== stopThisMic \|\| rec\.state === "inactive"\) return;/, "stale-generation / stale-recorder ticks are no-ops");
	const stopVad = segment("const stopVad = () => {", "const stopThisMic = () => {");
	assert.match(stopVad, /if \(vadStopped\) return;\s*vadStopped = true;/, "stopVad cleanup is guarded to run exactly once");
	assert.match(stopVad, /clearInterval\(vadTimer\)/, "cleanup clears the poll interval");
	assert.match(stopVad, /vadSource\?\.disconnect\(\)/, "cleanup disconnects the stream source");
	assert.match(stopVad, /vadAnalyser\?\.disconnect\(\)/, "cleanup disconnects the analyser");
	assert.match(stopVad, /ctxToClose\.close\(\)/, "cleanup closes the VAD AudioContext");
	assert.equal([...body.matchAll(/clearInterval\(vadTimer\)/g)].length, 1, "the poll interval is cleared in exactly one place");
	const stopBody = segment("const stopThisMic = () => {", "micStop = stopThisMic;");
	assert.ok(stopBody.indexOf("stopVad();") >= 0 && stopBody.indexOf("stopVad();") < stopBody.indexOf("rec.stop()"), "the micStop path cleans up VAD before stopping the recorder");
	assert.match(stopBody, /clearTimeout\(timer\);[\s\S]*?if \(micStop === stopThisMic\) micStop = null;/, "micStop still clears the 60s timer and self-nulls as the single exit");
	assert.match(body, /const timer = setTimeout\(\(\) => micStop\?\.\(\), MIC_MAX_MS\);/, "the 60s MIC_MAX_MS cap still sends via micStop");
	assert.match(body, /rec\.onstop = async \(\) => \{\s*stopVad\(\);/, "the rec.onstop path also cleans up VAD (a no-op after micStop already did)");
});

// Card 2: advanceConversation waits out a 400ms echo tail before re-listening, via a gen-checked
// timer that a new schedule supersedes and exitConversation cancels. Barge-in (the speaking click)
// is not routed through the delay and stays immediate.
test("advanceConversation echo-tail delay is 400ms, gen-checked, superseding and exit-cancellable; barge-in stays immediate", () => {
	assert.match(src, /const CONVO_ADVANCE_DELAY_MS = 400;/, "the echo-tail delay constant is 400ms");
	const advance = fnBody("advanceConversation");
	const genAt = advance.indexOf("const gen = convoGen;");
	const clearAt = advance.indexOf("if (convoAdvanceTimer !== null) clearTimeout(convoAdvanceTimer);");
	const setAt = advance.indexOf("convoAdvanceTimer = setTimeout(");
	const listenAt = advance.indexOf("startListening()", setAt);
	assert.ok(genAt >= 0 && clearAt > genAt && setAt > clearAt && listenAt > setAt, "advance captures the generation, supersedes any pending schedule, then listens only inside the timer");
	assert.match(advance, /if \(gen !== convoGen \|\| !convoOn\) return;/, "the delayed re-listen is gen-checked");
	assert.ok(advance.indexOf("if (gen !== convoGen") < listenAt, "the gen check runs before the delayed startListening()");
	assert.match(advance, /\}, CONVO_ADVANCE_DELAY_MS\);/, "the delay timer uses CONVO_ADVANCE_DELAY_MS");
	const exit = fnBody("exitConversation");
	assert.match(exit, /if \(convoAdvanceTimer !== null\) clearTimeout\(convoAdvanceTimer\);\s*convoAdvanceTimer = null;/, "exitConversation cancels a pending echo-tail re-listen");
	const handler = segment("convoBtn.onclick = async () => {", "\nfunction refreshConvoBtn()");
	const barge = handler.slice(handler.indexOf('convoPhase === "speaking"'), handler.indexOf("if (convoOn) { exitConversation(); return; }"));
	assert.match(barge, /await\s+startListening\(\);/, "barge-in still listens immediately on the speaking click");
	assert.doesNotMatch(barge, /convoAdvanceTimer|CONVO_ADVANCE_DELAY|setTimeout/, "barge-in is not routed through the echo-tail delay");
});

// Card 2: the recorder mime is picked from the candidate list via isTypeSupported (default
// construction when unavailable), the chosen type still flows through rec.mimeType into the blob,
// and a decode failure is retried once (a fresh AudioContext per clipToWavBase64 call) before the
// terminal cannot-decode exit.
test("MediaRecorder mime selection via isTypeSupported and decode retried once before the terminal catch", () => {
	const body = segment("async function startListening() {", "convoBtn.onclick = async () => {");
	assert.match(body, /const mimeCandidates = \["audio\/webm;codecs=opus", "audio\/webm", "audio\/ogg;codecs=opus", "audio\/mp4"\];/, "mime candidates are tried in opus/webm, webm, opus/ogg, mp4 order");
	assert.match(body, /typeof MediaRecorder\.isTypeSupported === "function" \? mimeCandidates\.find\(\(m\) => MediaRecorder\.isTypeSupported\(m\)\) : undefined/, "the mime is picked via isTypeSupported when available");
	assert.match(body, /const rec = mimeType \? new MediaRecorder\(stream, \{ mimeType \}\) : new MediaRecorder\(stream\);/, "without a supported candidate (or isTypeSupported) the recorder uses default construction");
	assert.match(body, /new Blob\(chunks, \{ type: rec\.mimeType \|\| "audio\/webm" \}\)/, "the recorded blob type still flows from rec.mimeType into the existing decode/send path");
	const onstop = segment("rec.onstop = async () => {", "rec.start();");
	const firstAt = onstop.indexOf("audio = await clipToWavBase64(blob);");
	const retryAt = firstAt >= 0 ? onstop.indexOf("audio = await clipToWavBase64(blob);", firstAt + 1) : -1;
	const terminalAt = onstop.indexOf("This recording could not be decoded in this browser.");
	assert.ok(firstAt >= 0 && retryAt > firstAt && terminalAt > retryAt, "decode is retried once before the terminal cannot-decode message");
	assert.equal([...onstop.matchAll(/await clipToWavBase64\(blob\)/g)].length, 2, "exactly two decode attempts: the first try plus one retry");
	assert.match(onstop.slice(terminalAt), /if \(convoOn\) exitConversation\(\);/, "a second decode failure still exits Conversation with today's message");
	const clip = segment("async function clipToWavBase64(blob) {", "async function startListening() {");
	assert.equal([...clip.matchAll(/new AudioContext\(\)/g)].length, 1, "each clip attempt creates a fresh AudioContext, so the retry decodes on a new context");
	assert.match(clip, /decoded = await ctx\.decodeAudioData\(await blob\.arrayBuffer\(\)\);/, "the decode itself is unchanged");
});

// Card 4 (thinking strand): maybeReadAloud records pendingAutoText while thinking REGARDLESS of
// step.speak (identical replies, first-reply-in-chat after the baseline reset on open, and
// tool-ending replies with text=null no longer strand phase="thinking" forever). A 3s grace timer
// armed on entering thinking and on the busy->idle edge re-arms while the agent stays busy (no
// absolute timeout) and, once idle, speaks the recorded text via the normal speakText entry (with
// the existing deferredAutoText stash on a pending/retired refusal) or re-listens with a message.
test("Card 4 thinking strand: pendingAutoText regardless of step.speak, grace arm/clear/re-arm-while-busy, idle speak-or-relisten recovery", () => {
	assert.match(src, /const CONVO_THINKING_GRACE_MS = 3000;/, "the thinking grace constant is 3000ms");
	const maybe = fnBody("maybeReadAloud");
	const recordAt = maybe.indexOf('if (text && convoOn && convoPhase === "thinking") pendingAutoText = text;');
	const gateAt = maybe.indexOf('if (step.speak && convoOn');
	assert.ok(recordAt >= 0 && gateAt > recordAt, "pendingAutoText is recorded BEFORE the step.speak gate, so a reply autoReadStep declines to speak is still recorded");
	assert.doesNotMatch(maybe.slice(recordAt, recordAt + 90), /step\.speak/, "the pendingAutoText recording does not key on step.speak");
	assert.match(maybe, /else if \(convoOn && convoPhase === "thinking"\) pendingAutoText = null;/, "a tool-ending reply (text null) clears any recorded text: there is nothing to speak");
	const clearAt = maybe.indexOf("clearConvoThinkingGrace();", gateAt);
	const pendNullAt = maybe.indexOf("pendingAutoText = null;", gateAt);
	const waitingAt = maybe.indexOf('convoPhase = "speak-waiting";', gateAt);
	assert.ok(gateAt >= 0 && clearAt > gateAt && pendNullAt > clearAt && waitingAt > pendNullAt, "the normal speak path clears the grace and pendingAutoText as it transitions to speak-waiting (no double-speak)");
	// Arm sites: entering thinking (voice-text branch) and the busy->idle edge (showWorking).
	const vt = segment('msg.type === "voice-text"', 'msg.type === "voice-audio"');
	assert.match(vt, /convoPhase\s*=\s*"thinking";[\s\S]*?armConvoThinkingGrace\(\);[\s\S]*?send\("followUp"\);/, "entering thinking arms the grace before the followUp is sent");
	const working = fnBody("showWorking");
	const wasBusyAt = working.indexOf('const wasBusy = document.body.classList.contains("busy");');
	const toggleAt = working.indexOf('document.body.classList.toggle("busy", !!text);');
	assert.ok(wasBusyAt >= 0 && toggleAt > wasBusyAt, "showWorking captures the previous busy state before toggling body.busy, so the busy->idle EDGE is detectable");
	assert.match(working, /else if \(!busy\) \{[\s\S]*?if \(wasBusy\) armConvoThinkingGrace\(\);/, "the busy->idle edge arms the grace");
	// Arm/fire mechanics.
	const arm = fnBody("armConvoThinkingGrace");
	assert.match(arm, /clearConvoThinkingGrace\(\);\s*if \(!convoOn \|\| convoPhase !== "thinking"\) return;/, "arming supersedes any existing grace timer and self-guards to the thinking phase");
	assert.match(arm, /const gen = convoGen;/, "the grace captures convoGen");
	assert.match(arm, /setTimeout\(\(\) => \{[\s\S]*?if \(gen !== convoGen\) return;/, "the grace fire is gen-guarded");
	assert.match(arm, /if \(!convoOn \|\| convoPhase !== "thinking"\) \{ pendingAutoText = null; return; \}/, "a fire after Conversation ended or the phase moved on clears pendingAutoText and exits quietly");
	assert.match(arm, /if \(document\.body\.classList\.contains\("busy"\)\) \{ armConvoThinkingGrace\(\); return; \}/, "still busy at fire time re-arms another grace interval instead of firing");
	const busyArmAt = arm.indexOf('if (document.body.classList.contains("busy"))');
	const pendingAt = arm.indexOf("const pending = pendingAutoText;");
	assert.doesNotMatch(arm.slice(busyArmAt, pendingAt), /speakText|advanceConversation/, "while busy the grace never speaks partial text or re-listens mid-run");
	assert.match(arm, /if \(deferredAutoText\) \{ armConvoThinkingGrace\(\); return; \}/, "while a deferred retired-response replay owns the reply, the grace keeps waiting for consumeRetiredSpeech");
	assert.doesNotMatch(arm, /Date\.now/, "there is no absolute thinking deadline: only the busy re-arm loop and the phase exit end the grace");
	assert.match(arm, /\}, CONVO_THINKING_GRACE_MS\);/, "the grace timer uses CONVO_THINKING_GRACE_MS");
	// Idle fire: recorded text speaks via the normal entry; nothing recorded re-listens via advance.
	assert.match(arm, /const pending = pendingAutoText;\s*pendingAutoText = null;\s*if \(!pending\) \{[\s\S]*?setVoiceMsg\("No spoken reply this time \u2014 listening again\."\);[\s\S]*?advanceConversation\(\);/, "idle with nothing to speak sets the explanatory message and advances (400ms delayed re-listen)");
	assert.match(arm, /convoPhase = "speak-waiting";[\s\S]*?speakText\(pending, true\);/, "idle with recorded text transitions to speak-waiting and speaks via the normal speakText(text, true) entry");
	assert.match(arm, /if \(!started\) \{\s*if \(\(ttsPending \|\| retiredTtsGen !== null\) && convoOn\) \{\s*retirePendingSpeech\(\);\s*deferredAutoText = pending;/, "a pending/retired refusal of the grace speak takes the existing deferredAutoText stash semantics (no parallel path)");
	// Clear sites.
	const clear = fnBody("clearConvoThinkingGrace");
	assert.match(clear, /if \(convoThinkingGraceTimer !== null\) clearTimeout\(convoThinkingGraceTimer\);\s*convoThinkingGraceTimer = null;/, "clearConvoThinkingGrace clears and nulls the timer");
	const exit = fnBody("exitConversation");
	assert.match(exit, /clearConvoThinkingGrace\(\);\s*pendingAutoText\s*=\s*null;/, "exitConversation clears the grace timer and pendingAutoText");
	const listen = segment("async function startListening() {", "convoBtn.onclick = async () => {");
	const listenClearAt = listen.indexOf("clearConvoThinkingGrace();");
	const micGuardAt = listen.indexOf("if (micStop || convoStarting) return false;");
	assert.ok(listenClearAt >= 0 && micGuardAt > listenClearAt, "startListening entry is a central grace clear point (before its guards)");
	assert.match(listen, /clearConvoThinkingGrace\(\);[^\n]*\n\s*pendingAutoText = null;/, "startListening also drops recorded pending text so it can never be spoken over a later turn");
});

// FLIP (Conversation STOP trap): the recording face keeps its visible "Stop" text but its title now
// says the conversation ends (the tap exits/discards) rather than that the recording is sent.
test("refreshConvoBtn recording face: visible Stop text, title 'Stop conversation', no stop-and-send title anywhere", () => {
	const refresh = fnBody("refreshConvoBtn");
	assert.match(refresh, /else if \(micStop\) \{[\s\S]*?convoBtn\.textContent = "Stop";[\s\S]*?convoBtn\.title = "Stop conversation";/, "the recording block keeps visible Stop text with the Stop conversation title");
	assert.doesNotMatch(src, /Stop recording and send/, "the old stop-and-send recording title is gone from app.js");
});

// FLIP (Conversation STOP trap): the README voice section no longer claims replies are read only up to
// 4,000 characters (long replies are now spoken in chunks), and it describes the hands-free loop.
test("README voice section: no stale 4,000-character claim, pause-to-send, and Stop discards the recording", () => {
	assert.doesNotMatch(readme, /only up to \*\*4,000 characters\*\*/, "the stale only-up-to-4,000-characters claim is gone from the README");
	assert.match(readme, /long replies in chunks/i, "the README says long replies are spoken in chunks");
	assert.match(readme, /pause/i, "the README describes pausing to send");
	assert.match(readme, /discard/i, "the README says Stop discards the current recording");
});
