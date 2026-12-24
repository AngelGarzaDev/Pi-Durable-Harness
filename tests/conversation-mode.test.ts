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
const stateJs = readFileSync(join(import.meta.dirname, "..", "public", "state.js"), "utf8");
const readme = readFileSync(join(import.meta.dirname, "..", "README.md"), "utf8");
// V0-1 flip (same-strength): the voice functions moved from app.js into the public/voice/ factories;
// fnBody/segmentIn search those sources too, with the same body assertions below.
const playerSrc = readFileSync(join(import.meta.dirname, "..", "public", "voice", "player.js"), "utf8");
const captureSrc = readFileSync(join(import.meta.dirname, "..", "public", "voice", "capture.js"), "utf8");
const conversationSrc = readFileSync(join(import.meta.dirname, "..", "public", "voice", "conversation.js"), "utf8");
const bargeInSrc = readFileSync(join(import.meta.dirname, "..", "public", "voice", "barge-in.js"), "utf8");
const voiceSrc = [src, playerSrc, captureSrc, conversationSrc].join("\n");
const voiceSources = [src, playerSrc, captureSrc, conversationSrc];

function fnBody(name: string): string {
	for (const source of voiceSources) {
		const start = source.indexOf(`function ${name}(`);
		if (start < 0) continue;
		const plain = source.indexOf("\nfunction ", start + 1);
		const async_ = source.indexOf("\nasync function ", start + 1);
		const candidates = [plain, async_].filter((n) => n >= 0);
		const next = candidates.length ? Math.min(...candidates) : -1;
		return source.slice(start, next < 0 ? undefined : next);
	}
	assert.fail(`${name} exists in public/app.js or public/voice/*.js`);
}

function segment(from: string, to: string): string {
	return segmentIn(src, from, to);
}

function segmentIn(source: string, from: string, to: string): string {
	const start = source.indexOf(from);
	assert.ok(start >= 0, `${from} is in its source file`);
	const end = source.indexOf(to, start);
	assert.ok(end > start, `${from} is followed by ${to}`);
	return source.slice(start, end);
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
	// MUTE-PTT-REMOVE absence pin: the mute/push-to-talk controls and machinery stay gone.
	assert.doesNotMatch(html, /id="mute"/, "no #mute button in index.html (MUTE-PTT-REMOVE)");
	assert.doesNotMatch(html, /id="ptt"/, "no #ptt button in index.html (MUTE-PTT-REMOVE)");
	assert.doesNotMatch(captureSrc, /pdw\.ptt|pttHeld|pttPress|pttRelease|setMuted/, "capture.js has no PTT mode or mute gate (MUTE-PTT-REMOVE)");
	assert.doesNotMatch(stateJs, /pttBtn/, "state.js exports no pttBtn (MUTE-PTT-REMOVE)");
	assert.doesNotMatch(bargeInSrc, /setMuted|muteHold|isMuted/, "barge-in.js has no mute state (MUTE-PTT-REMOVE)");
	assert.doesNotMatch(src, /muteBtn/, "app.js has no muteBtn wiring (MUTE-PTT-REMOVE)");
	const barStart = html.indexOf('<form id="f"');
	const convoAt = html.indexOf('id="convo"');
	assert.ok(barStart >= 0 && convoAt > barStart && convoAt < html.indexOf("</form>", barStart), "#convo sits in the composer bar");
		// PR7-3 flip (same-strength): declaration moved app.js -> state.js; assert reads state.js text.
	assert.match(stateJs, /const convoBtn = document\.getElementById\("convo"\);/, "state.js reads #convo as convoBtn");
});

test("the #convo CSS gate needs both voice services; the old #mic gate rule is gone", () => {
	// MUTE-PTT-REMOVE flip (same-strength): #ptt/#mute buttons and their voice-on gate clauses are gone; both #convo gates remain asserted.
	assert.match(css, /html:not\(\.tts-on\)\s+#convo,\s*html:not\(\.stt-on\)\s+#convo\s*\{\s*display:\s*none;\s*\}/, "both-gates rule hides #convo unless TTS and STT are both on");
	assert.doesNotMatch(css, /#ptt\b/, "no #ptt rule remains in app.css (MUTE-PTT-REMOVE)");
	assert.doesNotMatch(css, /#mute\b/, "no #mute rule remains in app.css (MUTE-PTT-REMOVE)");
	assert.doesNotMatch(css, /html:not\(\.stt-on\)\s+#mic/, "the old html:not(.stt-on) #mic rule is gone");
	assert.doesNotMatch(css, /#mic\b/, "no #mic rule remains in app.css");
});

// FLIP (Conversation STOP trap): a recording tap now exits/discards via exitConversation instead of
// sending the turn via a bare micStop() return; VAD/60s direct micStop sends are unchanged (pinned below).
test("convoBtn.onclick order: recording-exit first, then appState.convoStarting cancel, then speaking barge-in, then appState.convoOn exit, then the unlock+listen entry", () => {
	const handler = segment("convoBtn.onclick = async () => {", "\n// File uploads.");
	assert.match(handler, /convoBtn\.onclick\s*=\s*async\s*\(\)\s*=>\s*\{\s*if\s*\(appState.micStop\)\s*\{\s*exitConversation\("Conversation stopped: the current recording was discarded\."\);\s*return;\s*\}/, "a recording tap exits/discards as the toggle's literal first statement");
	assert.doesNotMatch(handler, /if \(appState.micStop\) return appState.micStop\(\);/, "a recording tap no longer sends the turn via a bare appState.micStop() return");
	const stopAt = handler.indexOf('if (appState.micStop) { exitConversation("Conversation stopped: the current recording was discarded."); return; }');
	const cancelAt = handler.indexOf("if (appState.convoStarting) { appState.convoGen++; return; }");
	const speakAt = handler.indexOf('appState.convoPhase === "speaking"');
	const exitAt = handler.indexOf("if (appState.convoOn) { exitConversation(); return; }");
	const unlockAt = handler.indexOf("unlockAudio();");
	const entryListenAt = handler.indexOf("startListening()", unlockAt);
	assert.ok(stopAt >= 0 && cancelAt > stopAt && speakAt > cancelAt && exitAt > speakAt && unlockAt > exitAt && entryListenAt > unlockAt, "recording-exit, then appState.convoStarting cancel, then barge-in, then exit, then unlockAudio() before the entry startListening()");
	const barge = handler.slice(speakAt, exitAt);
	assert.match(barge, /appState.convoGen\+\+;/, "barge-in bumps appState.convoGen to invalidate the playback continuation");
	assert.match(barge, /stopSpeech\(\);/, "barge-in stops the appState.current speech");
	assert.match(barge, /await\s+startListening\(\);/, "barge-in listens again");
	assert.match(handler, /if\s*\(appState.convoOn\)\s*\{\s*exitConversation\(\);\s*return;\s*\}(?:\s|\/\/[^\n]*)+if\s*\(document\.body\.classList\.contains\("busy"\)\)\s*\{\s*setVoiceMsg\("The assistant is still working[^"]*"\);\s*return;\s*\}\s*unlockAudio\(\)\;\s*let started\s*=\s*false;\s*try\s*\{\s*started\s*=\s*await\s+startListening\(\)\;\s*\}\s*catch\s*\{\s*started\s*=\s*false;\s*\}/, "the entry branch exits when already on, refuses while the model is busy, otherwise unlocks audio before startListening()");
});

// FLIP (conversation dead-end fix, Card 1): playback/TTS no longer refuse listening. startListening
// now stops speech and retires the outstanding TTS (barge-in at entry too) and proceeds to
// getUserMedia; the micStop/convoStarting, sttPending, disconnected and media-devices guards stay.
// FLIP (hands-free mic, Card 2): the primary getUserMedia call is now the constrained one-liner
// below (bare { audio: true } survives only as the OverconstrainedError fallback, pinned separately).
test("startListening keeps the mic/STT/socket guards before getUserMedia and retires speech instead of refusing for playback/TTS", () => {
	// L1 flip (same-strength): the clip body is now startClipListening (the RMS fallback path);
	// startListening is the dispatcher. Guards/pins below apply to the clip entry unchanged.
	const body = segmentIn(captureSrc, "async function startClipListening() {", "\n// --- Hands-free streaming session");
	const gumAt = body.indexOf("stream = await openMicStream();"); // L1 flip: constraints live in the shared openMicStream helper
	assert.ok(gumAt >= 0, "startListening calls getUserMedia");
	for (const guard of [
		"if (appState.micStop || appState.convoStarting) return false;",
		"if (appState.sttPending) {",
		'if (!appState.ws || appState.ws.readyState !== WebSocket.OPEN) {',
		"if (!navigator.mediaDevices?.getUserMedia",
	]) {
		const at = body.indexOf(guard);
		assert.ok(at >= 0 && at < gumAt, `guard comes before getUserMedia: ${guard}`);
	}
	assert.doesNotMatch(body, /\bvoiceBusy\b/, "the overloaded busy flag is gone (split into appState.sttPending/appState.ttsPending)");
	assert.match(body, /if\s*\(appState.sttPending\)\s*\{\s*setVoiceMsg\("Still transcribing the previous recording\u2026"\);\s*return false;\s*\}/, "listening during an STT wait is still refused");
	assert.doesNotMatch(body, /setVoiceMsg\("Still reading the previous reply\u2026"\)/, "playing/pending speech no longer refuses with the still-reading message (no dead end)");
	const retireAt = body.indexOf("retirePendingSpeech();");
	assert.ok(retireAt >= 0 && retireAt < gumAt, "retirePendingSpeech() runs before getUserMedia");
	assert.match(body, /if\s*\(\(appState.replyEl && !appState.replyEl\.paused\) \|\| appState.ttsPending \|\| appState.ttsLate\) \{\s*stopSpeech\(\);\s*retirePendingSpeech\(\);\s*\}/, "playing or pending/late speech is stopped and retired (barge-in), then listening proceeds");
	assert.match(body, /appState.convoOn\s*=\s*true;\s*appState.convoPhase\s*=\s*"listening";/, "a successful start switches Conversation on in the listening phase");
});

test("the voice-text handler in the transcribing phase re-listens on an empty transcript, or sends a appState.follow-up", () => {
	// PR7-5 flip (same-strength): dispatch is HANDLERS + named handler fns now; anchors are fn names.
	const vt = segment("function onVoiceTextMessage(msg)", "function onVoiceAudioMessage(msg)");
	assert.match(vt, /appState.convoOn\s*&&\s*appState.convoPhase\s*===\s*"transcribing"/, "the Conversation branch keys on the transcribing phase");
	assert.ok(vt.includes('setVoiceMsg("Didn\'t catch that \u2014 listening again. Click Conversation to stop.");'), "an empty transcript gets the re-listen message");
	assert.match(vt, /appState.convoPhase\s*=\s*"listening";[\s\S]*?startListening\(\)\.then\(\(started\)\s*=>\s*\{[^}]*exitConversation\(\);/, "the empty branch goes back to listening and exits if that fails");
	assert.match(vt, /input\.value\s*=\s*msg\.text;\s*growInput\(\);\s*appState.convoPhase\s*=\s*"thinking";[\s\S]*?send\("followUp"\);/, "a non-empty transcript fills the input, enters thinking and sends followUp");
	assert.ok(vt.includes('send("followUp")'), "the transcript is sent as a followUp");
});

// FLIP (conversation dead-end fix, Card 1): a pending/retired-speech refusal no longer exits
// Conversation — any still-pending request is retired first (so its eventual audio/error reaches
// consumeRetiredSpeech via the retired branches instead of playing on the normal path and stranding
// the stash), the reply is stashed as deferredAutoText, phase stays thinking, and
// consumeRetiredSpeech replays it when the retired response is consumed.
test("maybeReadAloud auto-reads only while Conversation is on (appState.convoOn), defers on pending/retired speech, and voiceOn hides #convo unless both services are on", () => {
	const maybe = fnBody("maybeReadAloud");
	assert.match(maybe, /step\.speak\s*&&\s*appState.convoOn\s*&&\s*appState.convoPhase\s*===\s*"thinking"\s*&&\s*document\.documentElement\.classList\.contains\("tts-on"\)/, "auto-read speaks only a conversation turn's reply (thinking phase) — never over a live recording");
	assert.doesNotMatch(maybe, /readAloud\.checked/, "maybeReadAloud no longer reads the removed checkbox");
	assert.doesNotMatch(maybe, /readaloud/, "maybeReadAloud has no #readaloud reference left");
	assert.match(maybe, /if\s*\(!started\)\s*\{\s*if\s*\(\(appState.ttsPending \|\| appState.retiredTtsGen !== null\) && appState.convoOn\) \{[\s\S]*?retirePendingSpeech\(\);\s*appState.deferredAutoText\s*=\s*text;[\s\S]*?appState.convoPhase\s*=\s*"thinking";/, "a pending/retired-only refusal retires the outstanding speech BEFORE stashing the reply (so a merely pending manual TTS reaches consumeRetiredSpeech via the retired path) and keeps the thinking phase instead of exiting");
	const retireCallAt = maybe.indexOf("retirePendingSpeech();");
	const stashAt = maybe.indexOf("appState.deferredAutoText = text;");
	assert.ok(retireCallAt >= 0 && stashAt > retireCallAt, "retirePendingSpeech() precedes the appState.deferredAutoText stash in maybeReadAloud");
	assert.match(maybe, /\}\s*else\s*\{\s*exitConversation\("Conversation stopped: the reply could not be read aloud\."\);/, "any other refusal (appState.ws closed, send failure) still exits Conversation");
	const consume = fnBody("consumeRetiredSpeech");
	assert.match(consume, /appState.retiredTtsGen\s*=\s*null;[\s\S]*?appState.ttsLate\s*=\s*false;[\s\S]*?appState.pendingText\s*=\s*null;/, "consuming a retired response clears the retired/late state");
	// FLIP (thinking-strand recovery, Card 4): the replay now clears the grace timer and any recorded
	// pendingAutoText before leaving thinking, so the grace cannot also fire for the deferred reply.
	assert.match(consume, /if\s*\(deferred && appState.convoOn && appState.convoPhase\s*===\s*"thinking"\)\s*\{\s*clearConvoThinkingGrace\(\);[^\n]*\n\s*appState.pendingAutoText\s*=\s*null;\s*appState.convoPhase\s*=\s*"speak-waiting";[\s\S]*?speakText\(deferred, true\)/, "a deferred reply replays (grace cleared, speak-waiting + speakText) when the retired response is consumed while still thinking");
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
	assert.match(playBytes, /appState.audioEl\.onended\s*=\s*\(\)\s*=>\s*\{[\s\S]*?(?:options\.onEnded\(\)|advanceConversation\(\));/, "onended settles playback by advancing the conversation (via onEnded for sequence chunks, only the final chunk advances)");
	assert.match(playBytes, /const report\s*=\s*\(msg\)\s*=>\s*\{[\s\S]*?setVoiceMsg\(msg\);\s*if\s*\(options\.onFailure\)\s*options\.onFailure\(\);\s*else if\s*\(settleConversation\(\)\)\s*exitConversation\(\);/, "a playback failure report fails its sequence (onFailure) or, by default, settles its generation and exits Conversation");
	assert.match(fnBody("failSpeechSequence"), /invalidateSpeechSequence\(\);\s*if\s*\(settleConversation\(\)\)\s*exitConversation\(\);/, "failSpeechSequence invalidates the sequence, then settles (exactly once per appState.playSeq) and exits Conversation");
	const advancePlayback = fnBody("advanceSpeechPlayback");
	// FLIP (S1b): the final-boundary branch clears the worklet sink (useWorklet block) between
	// deadSpeechChunks=null and advanceConversation(); guards and ordering otherwise unchanged.
	assert.match(advancePlayback, /finishedIndex === state\.chunks\.length - 1\) \{[\s\S]*?invalidateSpeechSequence\(\);\s*appState\.deadSpeechChunks = null;[\s\S]*?advanceConversation\(\);/, "only the final chunk advances Conversation (after the S1b worklet clear)");
	assert.match(advancePlayback, /if \(useWorklet\) \{[\s\S]*?sink\.clear\(\)[\s\S]*?setReplyPaused\(true\)/, "final chunk clears the worklet sink and pauses the reply shim before advancing");
	assert.doesNotMatch(advancePlayback.slice(0, advancePlayback.indexOf("finishedIndex === state.chunks.length")), /settleConversation|advanceConversation/, "intermediate onended never settles or advances Conversation");
	const settle = fnBody("settleConversation");
	assert.match(settle, /if\s*\(appState.convoSettledSeq\s*===\s*appState.playSeq\)\s*return false;/, "settleConversation settles each appState.playSeq generation exactly once");
	const advance = fnBody("advanceConversation");
	// FLIP (thinking-strand recovery, Card 4): advanceConversation now also admits the thinking phase
	// for the grace timer's nothing-to-speak recovery, and skips settleConversation for that entry
	// only (there is no playback generation to settle); speaking/speak-waiting entries still settle.
	assert.match(advance, /if\s*\(!appState.convoOn\s*\|\|\s*\(appState.convoPhase\s*!==\s*"speaking"\s*&&\s*appState.convoPhase\s*!==\s*"speak-waiting"\s*&&\s*appState.convoPhase\s*!==\s*"thinking"\)\)\s*return;/, "advance only runs from a speaking/speak-waiting phase (plus the grace timer's thinking recovery) while Conversation is on");
	assert.match(advance, /if\s*\(appState.convoPhase\s*!==\s*"thinking"\s*&&\s*!settleConversation\(\)\)\s*return;/, "advance goes through settleConversation for playback entries; the thinking recovery entry (no playback generation) skips it");
	assert.match(advance, /appState.convoPhase\s*=\s*"listening";[\s\S]*?startListening\(\)\.then\(\(started\)\s*=>\s*\{[^}]*exitConversation\(\);/, "advance listens again and exits if that fails");
	// FLIP (chunked player, Card 3): the watchdog moved from speakText to sendSpeechChunk, re-armed
	// per chunk send (previous timer cleared first); expiry semantics are unchanged.
	const sendChunk = fnBody("sendSpeechChunk");
	const watchdog = sendChunk.slice(sendChunk.indexOf("appState.ttsTimer = setTimeout"), sendChunk.indexOf("}, SPEAK_TIMEOUT_MS);"));
	assert.ok(watchdog.includes("exitConversation();"), "the per-chunk speak watchdog exits Conversation");
	assert.match(watchdog, /appState.ttsLate\s*=\s*true;/, "the per-chunk speak watchdog marks the outstanding request late");
	assert.match(sendChunk, /if\s*\(appState.ttsTimer\)\s*clearTimeout\(appState.ttsTimer\);\s*appState.ttsTimer\s*=\s*setTimeout/, "each chunk send re-arms the watchdog (previous timer cleared first)");
	// PR7-4 flip: onclose body is resetSocketState in app.js now (api.js calls it via initApi onClose).
	const onclose = segment("function resetSocketState() {", "initApi({");
	assert.ok(onclose.includes("exitConversation();"), "appState.ws.onclose exits Conversation");
	const open = segment("function onOpenMessage(msg)", "function onChatsMessage(msg)");
	assert.ok(open.includes("exitConversation();"), "opening a chat exits Conversation");
	const exit = fnBody("exitConversation");
	assert.match(exit, /if\s*\(wasOn\)\s*retirePendingSpeech\(\);/, "exitConversation retires a pending speak through the retirePendingSpeech helper");
	assert.match(exit, /onConversationExit\?\.\(\);/, "exitConversation releases the voice keep-going hold (VOICE-MODE-FIXES)");
	assert.match(src, /setVoiceKeepGoingHold\(true\)/, "entering Conversation mode sets the voice keep-going hold (VOICE-MODE-FIXES)");
	assert.match(src, /onConversationExit:\s*\(\)\s*=>\s*setVoiceKeepGoingHold\(false\)/, "createConversation wires exit to clear the voice keep-going hold (VOICE-MODE-FIXES)");
	assert.match(exit, /appState.deferredAutoText\s*=\s*null;/, "exitConversation clears any stashed deferred auto-read");
	const retire = fnBody("retirePendingSpeech");
	assert.match(retire, /if\s*\(!appState.ttsPending && !\(appState.ttsLate && appState.pendingText\)\) return;/, "retirePendingSpeech is a safe no-op when nothing is outstanding (neither pending nor late-with-text)");
	assert.match(retire, /if\s*\(appState.ttsTimer\)\s*clearTimeout\(appState.ttsTimer\);\s*appState.ttsTimer\s*=\s*null;\s*appState.ttsPending\s*=\s*false;\s*appState.ttsLate\s*=\s*true;/, "retirePendingSpeech clears the watchdog timer and marks the outstanding request late");
	assert.match(retire, /appState.retiredTtsGen\s*=\s*appState.ttsGen;/, "retirePendingSpeech snapshots the send generation so consumption is unambiguous");
	assert.doesNotMatch(retire, /appState.pendingText\s*=\s*null/, "retirePendingSpeech keeps appState.pendingText so the late response can be cached/consumed under it");
	// Review finding 2 (simple guard): while a retired outstanding snapshot exists, an unrelated
	// invalidation must not overwrite deadSpeechChunks (the retired sequence's chunk count) — retire
	// invalidates BEFORE setting retiredTtsGen, so its own invalidation still records the count.
	assert.match(fnBody("invalidateSpeechSequence"), /if \(appState.retiredTtsGen === null\) appState.deadSpeechChunks = appState.speechSeqState\.chunks\.length;/, "invalidateSpeechSequence only overwrites appState.deadSpeechChunks when no retired outstanding snapshot exists");
	const finishWait = fnBody("finishVoiceWait");
	assert.match(finishWait, /appState.ttsPending\s*=\s*false;/, "finishVoiceWait finishes the TTS wait");
	assert.doesNotMatch(finishWait, /appState.sttPending\s*=/, "finishVoiceWait is TTS-only and never assigns appState.sttPending (a retired TTS response cannot clear a new STT wait)");
});

test("review fixes: no speaking over a recording, no entry while busy, prompt-cancel works, and every terminal exit is pinned", () => {
	const handler = segment("convoBtn.onclick = async () => {", "\n// File uploads.");
	const cancelAt = handler.indexOf("if (appState.convoStarting) { appState.convoGen++; return; }");
	const speakAt = handler.indexOf('appState.convoPhase === "speaking"');
	assert.ok(cancelAt > handler.indexOf('if (appState.micStop) { exitConversation("Conversation stopped: the current recording was discarded."); return; }') && speakAt > cancelAt, "a click during the permission prompt cancels the pending entry (gen bump, after the recording-exit branch) instead of being ignored");
	const start = segmentIn(captureSrc, "async function startClipListening() {", "\n// --- Hands-free streaming session"); // L1 flip: clip entry segment (see guards test)
	assert.doesNotMatch(start, /classList\.contains\("busy"\)/, "the busy guard is scoped to the entry click, not shared startListening (advance/barge-in/re-listen must not exit on a queued appState.follow-up)");
	const handlerBusyAt = handler.indexOf('document.body.classList.contains("busy")');
	assert.ok(handlerBusyAt > handler.indexOf("if (appState.convoOn) { exitConversation(); return; }") && handlerBusyAt < handler.indexOf("unlockAudio();"), "the entry branch refuses while the model is busy, before unlocking/listening, and stays off");
	assert.doesNotMatch(start, /appState.convoPhase\s*=\s*"listening";\s*\/\/[^\n]*\ndiscardNextClip\s*=\s*false;/, "a successful start does not clear a pending appState.discardNextClip before the exited recorder's onstop can consume it");
	assert.doesNotMatch(start, /appState.convoOn\s*=\s*true;\s*appState.convoPhase\s*=\s*"listening";\s*appState.discardNextClip\s*=\s*false;/, "startListening success path leaves appState.discardNextClip for rec.onstop to consume");
	assert.match(start, /if\s*\(appState.discardNextClip\)\s*\{\s*appState.discardNextClip\s*=\s*false;\s*return;\s*\}/, "rec.onstop consumes appState.discardNextClip without decoding or sending");
	const decodeCatchAt = start.indexOf("This recording could not be decoded in this browser.");
	assert.ok(decodeCatchAt >= 0 && start.indexOf("exitConversation();", decodeCatchAt) > decodeCatchAt, "a decode failure while Conversation is on exits it");
	// FLIP (chunked player, Card 3): playWav is gone; a chunk's decode catch in handleSpeechAudio sets
	// the same cannot-play message and fails the sequence, which settles+exits exactly as playWav did.
	const chunkAudio = fnBody("handleSpeechAudio");
	assert.doesNotMatch(voiceSrc, /function playWav[(]/, "the single-clip playWav wrapper is replaced by the chunk player");
	assert.match(chunkAudio, /catch\s*\{[\s\S]*?setVoiceMsg\("The speech server returned audio this browser could not play\."\);[\s\S]*?failSpeechSequence\(state\);/, "the chunk decode catch sets the cannot-play message and fails the sequence");
	assert.match(fnBody("failSpeechSequence"), /invalidateSpeechSequence\(\);\s*if\s*\(settleConversation\(\)\)\s*exitConversation\(\);/, "the chunk decode failure settles and exits Conversation via failSpeechSequence");
	const playBytes = fnBody("playBytes");
	assert.ok([...playBytes.matchAll(/if\s*\(settleConversation\(\)\)\s*exitConversation\(\);/g)].length >= 2, "both playBytes failure exits are wired (object-URL catch and failure report)");
	const voiceErr = segment("function onVoiceAudioMessage(msg)", "function handleMessage(e)");
	// FLIP (conversation dead-end fix, Card 1): the blanket ">=3 exitConversation() in the voice segment"
	// pin is replaced by per-branch asserts — retired branches must NOT exit, the others still do.
	const retiredAudioAt = voiceErr.indexOf("if (retired) {");
	assert.ok(retiredAudioAt >= 0, "the retired voice-audio branch exists");
	const retiredAudio = voiceErr.slice(retiredAudioAt, voiceErr.indexOf("finishVoiceWait();", retiredAudioAt));
	// FLIP (chunked player, Card 3): the cache shape is {text, samples[]} (S1b: PCM Int16Array per chunk, was WAV bytes[]) and a retired chunk is cached
	// only when the dead sequence had exactly one chunk (a complete sequence); multi-chunk retired
	// audio is discarded (never a partial cache); the former audio-ready announcement is gone with the
	// Read aloud button (2026-12-20) — the cache is used only by automatic in-Conversation replays.
	assert.match(retiredAudio, /retiredChunks === 1 && lateText\) appState.cachedSpeech\s*=\s*\{ text: lateText, samples: \[samples\] \}/, "retired late audio from a single-chunk sequence is cached under appState.pendingText (lateText) as before, in the samples[] shape");
	assert.doesNotMatch(retiredAudio, /Audio is ready/, "no audio-ready announcement: with the Read aloud button gone there is no manual replay path to point at (cache still stored silently above)");
	assert.match(retiredAudio, /consumeRetiredSpeech\(\);/, "retired late audio is consumed via consumeRetiredSpeech");
	assert.doesNotMatch(retiredAudio, /exitConversation\(\)/, "retired late audio never exits Conversation");
	const lateAudioAt = voiceErr.indexOf("if (late && appState.pendingText) {");
	// FLIP (chunked player, Card 3): the normal branch now calls handleSpeechAudio instead of playWav.
	const lateAudio = voiceErr.slice(lateAudioAt, voiceErr.indexOf("handleSpeechAudio(msg.audio)", lateAudioAt));
	assert.match(lateAudio, /lateChunks === 1\) \{\s*appState.cachedSpeech\s*=\s*\{ text: lateText, samples: \[samples\] \}/, "watchdog-late audio from a single-chunk sequence is cached (samples[] shape) as before; a multi-chunk late chunk is discarded, never a partial cache");
	assert.match(lateAudio, /if\s*\(appState.convoOn\)\s*exitConversation\(\);/, "non-retired watchdog-late audio still exits Conversation (existing behavior kept)");
	// PR7-5 flip: cascade bodies are named fns now; ordering pin reads the guard conditions in
	// handleMessage (same order), body asserts read the named cascade fns (same-strength).
	const retiredErrAt = src.indexOf('msg.type === "error") && appState.retiredTtsGen');
	const sttErrAt = src.indexOf('msg.type === "error") && appState.sttPending', retiredErrAt);
	assert.ok(retiredErrAt >= 0 && sttErrAt > retiredErrAt, "the retired error branch comes before the appState.sttPending error branch");
	const retiredErr = fnBody("onResultErrorRetired");
	assert.match(retiredErr, /consumeRetiredSpeech\(\);/, "a retired-outstanding error is consumed via consumeRetiredSpeech");
	assert.doesNotMatch(retiredErr, /exitConversation\(\);/, "a retired-outstanding error never exits Conversation");
	assert.doesNotMatch(retiredErr, /appState.sttPending\s*=\s*false/, "a retired-outstanding error never clears a new turn's STT wait");
	const sttErr = fnBody("onResultErrorStt");
	assert.match(sttErr, /appState.sttPending\s*=\s*false;/, "the STT error branch clears appState.sttPending");
	assert.match(sttErr, /if\s*\(appState.convoOn\)\s*exitConversation\(\);/, "the STT error branch still exits Conversation");
	const ttsErr = fnBody("onResultErrorTts");
	assert.match(ttsErr, /finishVoiceWait\(\);/, "a pending-TTS error still finishes the TTS wait (the old voiceBusy branch, split by wait kind)");
	assert.match(ttsErr, /if\s*\(appState.convoOn\)\s*exitConversation\(\);/, "the pending-TTS error branch still exits Conversation");
	const reset = fnBody("resetWorkingTimer");
	assert.ok(reset.includes("exitConversation();"), "a conversation change (resetWorkingTimer) exits Conversation");
});

// Card 2: constrained getUserMedia with a single bare fallback on OverconstrainedError only; other
// errors keep the refused-message/exit flow. The mediaDevices guard stays in place, but on a
// non-secure origin its message names the origin and the HTTPS/localhost requirement.
test("mic constraints: echoCancellation all primary, true fallback on OverconstrainedError only, insecure-origin message", () => {
	// L1 flip (same-strength): constraints live in openMicStream (see assertions below).
	const helper = segmentIn(captureSrc, "async function openMicStream() {", "async function startClipListening() {");
	assert.match(helper, /\{ channelCount: 1, echoCancellation: "all", noiseSuppression: true, autoGainControl: true \}/, "primary asks one channel with echoCancellation all, noise suppression and auto gain");
	assert.match(helper, /\{ channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true \}/, "the OverconstrainedError fallback is plain echoCancellation true");
	assert.match(helper, /catch \(e\) \{[\s\S]*?if \(!e \|\| e\.name !== "OverconstrainedError"\) throw e;/, "only OverconstrainedError retries; anything else is rethrown unchanged");
	const bareAt = helper.indexOf("\n\t\ttrue,\n");
	assert.ok(bareAt > helper.indexOf("echoCancellation: true"), "the bare { audio: true } attempt runs last");
	assert.equal([...helper.matchAll(/^\t\ttrue,$/gm)].length, 1, "the bare fallback appears exactly once");
	assert.match(helper, /getUserMedia\(\{ audio: attempts\[i\] \}\)/, "each attempt goes through getUserMedia as { audio: attempt }");
	assert.match(helper, /throw lastErr;/, "when every attempt is overconstrained the last error propagates to the refused flow");
	const body = segmentIn(captureSrc, "async function startClipListening() {", "\n// --- Hands-free streaming session");
	const openAt = body.indexOf("stream = await openMicStream();");
	assert.ok(openAt >= 0, "the clip path opens the mic through the shared openMicStream helper");
	// (the OverconstrainedError-only retry chain is pinned on openMicStream above)
	// bare-fallback ordering/count pinned on openMicStream above
	const refusedAt = body.indexOf('setVoiceMsg("Microphone access was refused.");');
	assert.ok(refusedAt > openAt, "other getUserMedia errors reach the existing refused flow (openMicStream rethrows them)");
	assert.match(body.slice(refusedAt), /if \(appState.convoOn\) exitConversation\(\);\s*return false;/, "a refused microphone still exits Conversation and returns false");
	const guardAt = body.indexOf("if (!navigator.mediaDevices?.getUserMedia");
	assert.ok(guardAt >= 0 && guardAt < openAt, "the mediaDevices guard still sits before getUserMedia");
	assert.match(body, /!window\.isSecureContext[\s\S]*?Recording needs HTTPS or localhost[\s\S]*?window\.location\.origin/, "on a non-secure origin the guard message names the origin and says recording needs HTTPS or localhost");
	assert.match(body, /: "This browser cannot record audio\."\);/, "in a secure context the guard keeps today's cannot-record message");
});

// Card 2: hands-free endpointing. The VAD poll starts after rec.start(), computes RMS from a
// 1024-point AnalyserNode every VAD_POLL_MS, never counts a non-running AudioContext toward an
// endpoint, endpoints only through the existing micStop(), and cleans up exactly once via stopVad
// from both micStop and rec.onstop. The button's recording tap now exits/discards instead of sending,
// while VAD endpointing and the 60s cap still send via direct micStop() calls, unchanged.
test("startListening VAD poll wiring: start after rec.start(), suspended never counts, endpoint via appState.micStop, exactly-once cleanup in both stop paths", () => {
	const body = segmentIn(captureSrc, "async function startClipListening() {", "\n// --- Hands-free streaming session"); // L1 flip: RMS poll wiring lives in the clip entry now
	// FLIP (chunked player, Card 3): splitSpeechChunks joined the same voice-view import; the VAD pins are unchanged.
	// FO T2 flip (same-strength, 2026-12-18): the duplicate voice-view import lines merged into one; applyEmotionTag/speechCacheKey joined this line.
	// PR7-2 flip (same-strength): view modules moved to public/views/; app.js spec is ./views/<name>.js.
	// V0-1 flip (same-strength): each voice module now imports exactly the pure helpers it uses;
	// app.js keeps only speechCacheKey (the voice-audio handler's cache writes).
		// S1b flip (same-strength): encodeWav joined the player import for the element fallback encode.
		// TTS-VOICE-CLONE flip (same-strength): speechVoiceKey joined both imports for model/voice cache keys; app.js now keeps speechCacheKey + speechVoiceKey; speechEmotionTag joined the player import (turbo-only emotion tags).
	assert.match(playerSrc, /import \{ cleanForSpeech, splitSpeechChunks, applyEmotionTag, speechCacheKey, speechVoiceKey, speechEmotionTag, encodeWav \} from "\.\.\/views\/voice-view\.js";/, "player.js imports the pure speech helpers it uses");
	assert.match(captureSrc, /import \{ encodeWav, vadStep, VAD_POLL_MS \} from "\.\.\/views\/voice-view\.js";/, "capture.js imports the pure vadStep and poll constant (plus encodeWav for clip conversion)");
	assert.match(conversationSrc, /import \{ autoReadStep \} from "\.\.\/views\/voice-view\.js";/, "conversation.js imports autoReadStep");
	assert.match(src, /import \{ speechCacheKey, speechVoiceKey \} from "\.\/views\/voice-view\.js";/, "app.js keeps the speechCacheKey/speechVoiceKey imports its voice-audio handler uses");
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
	assert.match(body, /if \(step\.endpoint\) appState.micStop\(\);/, "an endpoint stops through the existing appState.micStop() directly, so VAD silence still sends (unlike the button's recording tap, which now exits/discards)");
	const runningAt = body.indexOf('vadCtx.state !== "running"');
	const floatAt = body.indexOf("vadAnalyser.getFloatTimeDomainData(samples);");
	const vadStepAt = body.indexOf("vadStep(vadState, rms, VAD_POLL_MS)");
	assert.ok(runningAt >= 0 && runningAt < floatAt && floatAt < vadStepAt, "the not-running guard comes before sampling/vadStep, so a suspended context's silence never counts toward an endpoint");
	assert.match(body, /if \(vadStopped \|\| gen !== appState.convoGen \|\| appState.micStop !== stopThisMic \|\| rec\.state === "inactive"\) return;/, "stale-generation / stale-recorder ticks are no-ops");
	const stopVad = segmentIn(captureSrc, "const stopVad = () => {", "const stopThisMic = () => {");
	assert.match(stopVad, /if \(vadStopped\) return;\s*vadStopped = true;/, "stopVad cleanup is guarded to run exactly once");
	assert.match(stopVad, /clearInterval\(vadTimer\)/, "cleanup clears the poll interval");
	assert.match(stopVad, /vadSource\?\.disconnect\(\)/, "cleanup disconnects the stream source");
	assert.match(stopVad, /vadAnalyser\?\.disconnect\(\)/, "cleanup disconnects the analyser");
	assert.match(stopVad, /ctxToClose\.close\(\)/, "cleanup closes the VAD AudioContext");
	assert.equal([...body.matchAll(/clearInterval\(vadTimer\)/g)].length, 1, "the poll interval is cleared in exactly one place");
	const stopBody = segmentIn(captureSrc, "const stopThisMic = () => {", "appState.micStop = stopThisMic;");
	assert.ok(stopBody.indexOf("stopVad();") >= 0 && stopBody.indexOf("stopVad();") < stopBody.indexOf("rec.stop()"), "the appState.micStop path cleans up VAD before stopping the recorder");
	assert.match(stopBody, /clearTimeout\(timer\);[\s\S]*?if \(appState.micStop === stopThisMic\) appState.micStop = null;/, "appState.micStop still clears the 60s timer and self-nulls as the single exit");
	assert.match(body, /const timer = setTimeout\(\(\) => appState.micStop\?\.\(\), MIC_MAX_MS\);/, "the 60s MIC_MAX_MS cap still sends via appState.micStop");
	assert.match(body, /rec\.onstop = async \(\) => \{\s*stopVad\(\);/, "the rec.onstop path also cleans up VAD (a no-op after appState.micStop already did)");
});

// Card 2: advanceConversation waits out a 400ms echo tail before re-listening, via a gen-checked
// timer that a new schedule supersedes and exitConversation cancels. Barge-in (the speaking click)
// is not routed through the delay and stays immediate.
test("advanceConversation echo-tail delay is 400ms, gen-checked, superseding and exit-cancellable; barge-in stays immediate", () => {
		// PR7-3 flip: declaration moved app.js -> state.js.
	assert.match(stateJs, /const CONVO_ADVANCE_DELAY_MS = 400;/, "the echo-tail delay constant is 400ms (state.js)");
	const advance = fnBody("advanceConversation");
	const genAt = advance.indexOf("const gen = appState.convoGen;");
	const clearAt = advance.indexOf("if (appState.convoAdvanceTimer !== null) clearTimeout(appState.convoAdvanceTimer);");
	const setAt = advance.indexOf("appState.convoAdvanceTimer = setTimeout(");
	const listenAt = advance.indexOf("startListening()", setAt);
	assert.ok(genAt >= 0 && clearAt > genAt && setAt > clearAt && listenAt > setAt, "advance captures the generation, supersedes any pending schedule, then listens only inside the timer");
	assert.match(advance, /if \(gen !== appState.convoGen \|\| !appState.convoOn\) return;/, "the delayed re-listen is gen-checked");
	assert.ok(advance.indexOf("if (gen !== appState.convoGen") < listenAt, "the gen check runs before the delayed startListening()");
	assert.match(advance, /\}, CONVO_ADVANCE_DELAY_MS\);/, "the delay timer uses CONVO_ADVANCE_DELAY_MS");
	const exit = fnBody("exitConversation");
	assert.match(exit, /if \(appState.convoAdvanceTimer !== null\) clearTimeout\(appState.convoAdvanceTimer\);\s*appState.convoAdvanceTimer = null;/, "exitConversation cancels a pending echo-tail re-listen");
	const handler = segment("convoBtn.onclick = async () => {", "\n// File uploads.");
	const barge = handler.slice(handler.indexOf('appState.convoPhase === "speaking"'), handler.indexOf("if (appState.convoOn) { exitConversation(); return; }"));
	assert.match(barge, /await\s+startListening\(\);/, "barge-in still listens immediately on the speaking click");
	assert.doesNotMatch(barge, /appState.convoAdvanceTimer|CONVO_ADVANCE_DELAY|setTimeout/, "barge-in is not routed through the echo-tail delay");
});

// Card 2: the recorder mime is picked from the candidate list via isTypeSupported (default
// construction when unavailable), the chosen type still flows through rec.mimeType into the blob,
// and a decode failure is retried once (a fresh AudioContext per clipToWavBase64 call) before the
// terminal cannot-decode exit.
test("MediaRecorder mime selection via isTypeSupported and decode retried once before the terminal catch", () => {
	const body = segmentIn(captureSrc, "async function startClipListening() {", "\n// --- Hands-free streaming session"); // L1 flip: clip entry segment (see guards test)
	assert.match(body, /const mimeCandidates = \["audio\/webm;codecs=opus", "audio\/webm", "audio\/ogg;codecs=opus", "audio\/mp4"\];/, "mime candidates are tried in opus/webm, webm, opus/ogg, mp4 order");
	assert.match(body, /typeof MediaRecorder\.isTypeSupported === "function" \? mimeCandidates\.find\(\(m\) => MediaRecorder\.isTypeSupported\(m\)\) : undefined/, "the mime is picked via isTypeSupported when available");
	assert.match(body, /const rec = mimeType \? new MediaRecorder\(stream, \{ mimeType \}\) : new MediaRecorder\(stream\);/, "without a supported candidate (or isTypeSupported) the recorder uses default construction");
	assert.match(body, /new Blob\(chunks, \{ type: rec\.mimeType \|\| "audio\/webm" \}\)/, "the recorded blob type still flows from rec.mimeType into the existing decode/send path");
	const onstop = segmentIn(captureSrc, "rec.onstop = async () => {", "rec.start();");
	assert.match(onstop, /const retainForDebug = deps\.debug\?\.isEnabled\(\) === true;/, "VF3 L3: debug retention is snapshotted at stop time, so the arg is threaded through both decode attempts");
	const firstAt = onstop.indexOf("audio = await clipToWavBase64(blob, retainForDebug);");
	const retryAt = firstAt >= 0 ? onstop.indexOf("audio = await clipToWavBase64(blob, retainForDebug);", firstAt + 1) : -1;
	const terminalAt = onstop.indexOf("This recording could not be decoded in this browser.");
	assert.ok(firstAt >= 0 && retryAt > firstAt && terminalAt > retryAt, "decode is retried once before the terminal cannot-decode message");
	assert.equal([...onstop.matchAll(/await clipToWavBase64\(blob, retainForDebug\)/g)].length, 2, "exactly two decode attempts: the first try plus one retry");
	assert.match(onstop.slice(terminalAt), /if \(appState.convoOn\) exitConversation\(\);/, "a second decode failure still exits Conversation with today's message");
	const clip = segmentIn(captureSrc, "async function clipToWavBase64(blob, retainForDebug) {", "async function openMicStream() {"); // L1 flip: helper now sits between clipToWavBase64 and the entries
	assert.equal([...clip.matchAll(/new AudioContext\(\)/g)].length, 1, "each clip attempt creates a fresh AudioContext, so the retry decodes on a new context");
	assert.match(clip, /decoded = await ctx\.decodeAudioData\(await blob\.arrayBuffer\(\)\);/, "the decode itself is unchanged");
});

// Card 4 (thinking strand): maybeReadAloud records pendingAutoText while thinking REGARDLESS of
// step.speak (identical replies, first-reply-in-chat after the baseline reset on open, and
// tool-ending replies with text=null no longer strand phase="thinking" forever). A 3s grace timer
// armed on entering thinking and on the busy->idle edge re-arms while the agent stays busy (no
// absolute timeout) and, once idle, speaks the recorded text via the normal speakText entry (with
// the existing deferredAutoText stash on a pending/retired refusal) or re-listens with a message.
test("Card 4 thinking strand: appState.pendingAutoText regardless of step.speak, grace arm/clear/re-arm-while-busy, idle speak-or-relisten recovery", () => {
		// PR7-3 flip: declaration moved app.js -> state.js.
	assert.match(stateJs, /const CONVO_THINKING_GRACE_MS = 3000;/, "the thinking grace constant is 3000ms (state.js)");
	const maybe = fnBody("maybeReadAloud");
	const recordAt = maybe.indexOf('if (text && appState.convoOn && appState.convoPhase === "thinking") appState.pendingAutoText = text;');
	const gateAt = maybe.indexOf('if (step.speak && appState.convoOn');
	assert.ok(recordAt >= 0 && gateAt > recordAt, "appState.pendingAutoText is recorded BEFORE the step.speak gate, so a reply autoReadStep declines to speak is still recorded");
	assert.doesNotMatch(maybe.slice(recordAt, recordAt + 90), /step\.speak/, "the appState.pendingAutoText recording does not key on step.speak");
	assert.match(maybe, /else if \(appState.convoOn && appState.convoPhase === "thinking"\) appState.pendingAutoText = null;/, "a tool-ending reply (text null) clears any recorded text: there is nothing to speak");
	const clearAt = maybe.indexOf("clearConvoThinkingGrace();", gateAt);
	const pendNullAt = maybe.indexOf("appState.pendingAutoText = null;", gateAt);
	const waitingAt = maybe.indexOf('appState.convoPhase = "speak-waiting";', gateAt);
	assert.ok(gateAt >= 0 && clearAt > gateAt && pendNullAt > clearAt && waitingAt > pendNullAt, "the normal speak path clears the grace and appState.pendingAutoText as it transitions to speak-waiting (no double-speak)");
	// Arm sites: entering thinking (voice-text branch) and the busy->idle edge (showWorking).
	const vt = segment("function onVoiceTextMessage(msg)", "function onVoiceAudioMessage(msg)");
	assert.match(vt, /appState.convoPhase\s*=\s*"thinking";[\s\S]*?armConvoThinkingGrace\(\);[\s\S]*?send\("followUp"\);/, "entering thinking arms the grace before the followUp is sent");
	const working = fnBody("showWorking");
	const wasBusyAt = working.indexOf('const wasBusy = document.body.classList.contains("busy");');
	const toggleAt = working.indexOf('document.body.classList.toggle("busy", !!text);');
	assert.ok(wasBusyAt >= 0 && toggleAt > wasBusyAt, "showWorking captures the previous busy state before toggling body.busy, so the busy->idle EDGE is detectable");
	assert.match(working, /else if \(!busy\) \{[\s\S]*?if \(wasBusy\) armConvoThinkingGrace\(\);/, "the busy->idle edge arms the grace");
	// Arm/fire mechanics.
	const arm = fnBody("armConvoThinkingGrace");
	assert.match(arm, /clearConvoThinkingGrace\(\);\s*if \(!appState.convoOn \|\| appState.convoPhase !== "thinking"\) return;/, "arming supersedes any existing grace timer and self-guards to the thinking phase");
	assert.match(arm, /const gen = appState.convoGen;/, "the grace captures appState.convoGen");
	assert.match(arm, /setTimeout\(\(\) => \{[\s\S]*?if \(gen !== appState.convoGen\) return;/, "the grace fire is gen-guarded");
	assert.match(arm, /if \(!appState.convoOn \|\| appState.convoPhase !== "thinking"\) \{ appState.pendingAutoText = null; return; \}/, "a fire after Conversation ended or the phase moved on clears appState.pendingAutoText and exits quietly");
	assert.match(arm, /if \(document\.body\.classList\.contains\("busy"\)\) \{ armConvoThinkingGrace\(\); return; \}/, "still busy at fire time re-arms another grace interval instead of firing");
	const busyArmAt = arm.indexOf('if (document.body.classList.contains("busy"))');
	const pendingAt = arm.indexOf("const pending = appState.pendingAutoText;");
	assert.doesNotMatch(arm.slice(busyArmAt, pendingAt), /speakText|advanceConversation/, "while busy the grace never speaks partial text or re-listens mid-run");
	assert.match(arm, /if \(appState.deferredAutoText\) \{ armConvoThinkingGrace\(\); return; \}/, "while a deferred retired-response replay owns the reply, the grace keeps waiting for consumeRetiredSpeech");
	assert.doesNotMatch(arm, /Date\.now/, "there is no absolute thinking deadline: only the busy re-arm loop and the phase exit end the grace");
	assert.match(arm, /\}, CONVO_THINKING_GRACE_MS\);/, "the grace timer uses CONVO_THINKING_GRACE_MS");
	// Idle fire: recorded text speaks via the normal entry; nothing recorded re-listens via advance.
	assert.match(arm, /const pending = appState.pendingAutoText;\s*appState.pendingAutoText = null;\s*if \(!pending\) \{[\s\S]*?setVoiceMsg\("No spoken reply this time \u2014 listening again\."\);[\s\S]*?advanceConversation\(\);/, "idle with nothing to speak sets the explanatory message and advances (400ms delayed re-listen)");
	assert.match(arm, /appState.convoPhase = "speak-waiting";[\s\S]*?speakText\(pending, true\);/, "idle with recorded text transitions to speak-waiting and speaks via the normal speakText(text, true) entry");
	assert.match(arm, /if \(!started\) \{\s*if \(\(appState.ttsPending \|\| appState.retiredTtsGen !== null\) && appState.convoOn\) \{\s*retirePendingSpeech\(\);\s*appState.deferredAutoText = pending;/, "a pending/retired refusal of the grace speak takes the existing appState.deferredAutoText stash semantics (no parallel path)");
	// Clear sites.
	const clear = fnBody("clearConvoThinkingGrace");
	assert.match(clear, /if \(appState.convoThinkingGraceTimer !== null\) clearTimeout\(appState.convoThinkingGraceTimer\);\s*appState.convoThinkingGraceTimer = null;/, "clearConvoThinkingGrace clears and nulls the timer");
	const exit = fnBody("exitConversation");
	assert.match(exit, /clearConvoThinkingGrace\(\);\s*appState.pendingAutoText\s*=\s*null;/, "exitConversation clears the grace timer and appState.pendingAutoText");
	const listen = segmentIn(captureSrc, "async function startClipListening() {", "\n// --- Hands-free streaming session"); // L1 flip: clip entry is one of the two grace-clear entries
	const listenClearAt = listen.indexOf("clearConvoThinkingGrace();");
	const micGuardAt = listen.indexOf("if (appState.micStop || appState.convoStarting) return false;");
	assert.ok(listenClearAt >= 0 && micGuardAt > listenClearAt, "startListening entry is a central grace clear point (before its guards)");
	assert.match(listen, /clearConvoThinkingGrace\(\);[^\n]*\n\s*appState.pendingAutoText = null;/, "startListening also drops recorded pending text so it can never be spoken over a later turn");
	const streamEntry = segmentIn(captureSrc, "async function startStreamSession() {", "async function startListening() {");
	assert.match(streamEntry, /clearConvoThinkingGrace\(\);\s*appState\.pendingAutoText = null;/, "the L1 streaming entry is the same grace clear point (before its guards)");
});

// FLIP (Conversation STOP trap): the recording face keeps its visible "Stop" text but its title now
// says the conversation ends (the tap exits/discards) rather than that the recording is sent.
test("refreshConvoBtn recording face: visible Stop text, title 'Stop conversation', no stop-and-send title anywhere", () => {
	const refresh = fnBody("refreshConvoBtn");
	assert.match(refresh, /else if \(appState.micStop\) \{[\s\S]*?convoBtn\.textContent = "Stop";[\s\S]*?convoBtn\.title = "Stop conversation";/, "the recording block keeps visible Stop text with the Stop conversation title");
	assert.doesNotMatch(voiceSrc, /Stop recording and send/, "the old stop-and-send recording title is gone from app.js and the voice modules");
});

// FLIP (Conversation STOP trap): the README voice section no longer claims replies are read only up to
// 4,000 characters (long replies are now spoken in chunks), and it describes the hands-free loop.
test("README voice section: no stale 4,000-character claim, pause-to-send, and Stop discards the recording", () => {
	assert.doesNotMatch(readme, /only up to \*\*4,000 characters\*\*/, "the stale only-up-to-4,000-characters claim is gone from the README");
	assert.match(readme, /long replies in chunks/i, "the README says long replies are spoken in chunks");
	assert.match(readme, /pause/i, "the README describes pausing to send");
	assert.match(readme, /discard/i, "the README says Stop discards the current recording");
});
