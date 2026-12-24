// Playback reliability (public/voice/player.js): one reply element, unlocked by the click that starts
// Conversation (the per-reply Read aloud button was removed 2026-12-20; automatic playback remains);
// playWav/playBytes guard superseded generations and report playback failures, and speakText caches
// audio and arms a watchdog. Static checks of the source, in the style of tests/chat-stats.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const src = readFileSync(join(import.meta.dirname, "..", "public", "app.js"), "utf8");
const stateJs = readFileSync(join(import.meta.dirname, "..", "public", "state.js"), "utf8");
// V0-1 flip (same-strength): the voice functions moved from app.js into the public/voice/ factories;
// fnBody searches those sources too, with the same body assertions below.
const playerSrc = readFileSync(join(import.meta.dirname, "..", "public", "voice", "player.js"), "utf8");
const captureSrc = readFileSync(join(import.meta.dirname, "..", "public", "voice", "capture.js"), "utf8");
const conversationSrc = readFileSync(join(import.meta.dirname, "..", "public", "voice", "conversation.js"), "utf8");
const cssSrc = readFileSync(join(import.meta.dirname, "..", "public", "app.css"), "utf8");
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

// FLIP (S1b): unlockAudio now dispatches to the worklet sink by default; the element
// unlock body is retained verbatim as elementUnlock (init-failure fallback), pinned same-strength.
test("elementUnlock plays a silent clip on one element and restores it", () => {
	const body = fnBody("elementUnlock");
	const dispatch = fnBody("unlockAudio");
	assert.match(dispatch, /ensureSink\(\)\.then\(\(s\) => s\.resumeCtx\(\)\)/, "unlockAudio creates/resumes the worklet sink inside the gesture");
	assert.match(dispatch, /sinkMode = "element"; elementUnlock\(\);/, "worklet init failure falls back to the element unlock");
	assert.match(body, /appState.replyEl\.src = appState.silentUrl;/, "unlock loads the silent clip, never a reply URL");
	assert.match(body, /appState.replyEl\.muted = true;/, "unlock is muted");
	assert.match(body, /appState.replyEl\.play\(\)/, "unlock calls play()");
	assert.match(body, /if \(appState.replyEl && !appState.replyEl\.paused\) return;/, "a playing reply is never interrupted");
	assert.match(body, /if \(appState.replyEl\.src !== appState.silentUrl\) return;/, "done only touches the element while it holds the silent clip");
	assert.match(body, /appState.replyEl\.pause\(\);\s*appState.replyEl\.currentTime = 0;\s*appState.replyEl\.muted = false;/, "done pauses, rewinds and unmutes");
	assert.match(body, /p\.then\(done, done\)/, "both play() outcomes run done");
});

test("the Conversation button unlocks audio on the click; the per-reply Read aloud button is gone", () => {
	// FLIP (conversation mode): the checkbox onchange unlock pin is gone with the checkbox; the Conversation
	// entry click now unlocks first, synchronously, before startListening collects the entry recording.
	assert.match(src, /convoBtn\.onclick = async \(\) => \{[\s\S]*?unlockAudio\(\);\s*let started = false;\s*try \{\s*started = await startListening\(\);\s*\} catch \{\s*started = false;\s*\}/, "Conversation entry unlocks on the click before listening");
	assert.doesNotMatch(voiceSrc, /function speakButton\(/, "no per-reply Read aloud button builder remains in app/player sources");
	assert.doesNotMatch(voiceSrc, /speakbtn/, "no Read aloud button class remains in the JS sources");
	assert.doesNotMatch(cssSrc, /speakbtn/, "no Read aloud button CSS remains");
});

// FLIP (chunked TTS player, Card 3): playWav is gone. Base64 decoding now happens when a chunk's
// voice-audio lands in handleSpeechAudio (the bytes must be buffered for later chunks and for the
// complete-sequence cache), allocating the sequence's one playSeq on a first-chunk decode failure
// exactly as playWav allocated its generation before decoding.
// FLIP (S1b): chunks are buffered as decoded PCM samples (wavToPcm16 at landing), not WAV bytes.
test("handleSpeechAudio decodes inside try/catch, buffers the chunk PCM samples and allocates one appState.playSeq per sequence", () => {
	const body = fnBody("handleSpeechAudio");
	assert.doesNotMatch(voiceSrc, /function playWav[(]/, "the single-clip playWav wrapper is replaced by the chunk player");
	assert.match(body, /if [(]state[.]playGen === null[)] state[.]playGen = [\+][\+]appState.playSeq;/, "one appState.playSeq is allocated per sequence at its first playback/decode");
	assert.match(body, /let samples;\s*try \{\s*const bytes = Uint8Array\.from\(atob\(audio\), \(c\) => c\.charCodeAt\(0\)\);\s*samples = wavToPcm16\(bytes\);/, "base64 decoding and WAV-to-PCM conversion are inside try");
	assert.match(body, /catch \{\s*if [(]state[.]playGen === null[)] state[.]playGen = [\+][\+]appState.playSeq;[\s\S]*?setVoiceMsg[(]"The speech server returned audio this browser could not play[.]"[)];\s*failSpeechSequence[(]state[)];/, "undecodable audio gets the cannot-play message and fails the sequence (settle+exit inside failSpeechSequence)");
	assert.match(body, /state\.samples\[expected\] = samples;/, "decoded chunk PCM samples are buffered at their send-order index");
	assert.match(body, /state\.playingIndex < 0 && state\.nextToPlay === expected\) playSpeechChunk\(state, expected\);/, "a landed chunk starts playing only when the player is waiting for exactly it (otherwise it stays buffered)");
});

test("playBytes reuses the unlocked element, guards superseded generations and reports playback failures", () => {
	const body = fnBody("playBytes");
	assert.match(body, /appState.audioEl = appState.replyEl;/, "reply plays through the unlocked element");
	assert.match(body, /appState.audioEl\.src = appState.audioUrl;/, "reply sets its own blob URL on that element");
	assert.doesNotMatch(body, /new Audio\(appState.audioUrl\)/, "no new element per reply");
	assert.match(body, /let reported = false;/, "one reported flag per playBytes call");
	// FLIP (chunked player): with an onFailure option (every sequence chunk) a failure goes to
	// failSpeechSequence, which invalidates the sequence then does the same settle+exit; the
	// no-option default keeps the settle+exit below verbatim.
	// FLIP (conversation mode): report also ignores a playback superseded by a Conversation barge-in/exit
	// (cgen), and a failure report settles its generation and exits Conversation; message wording is unchanged.
	assert.match(body, /const report = \(msg\) => \{\s*if \(reported \|\| gen !== appState.playSeq \|\| cgen !== appState.convoGen\) return;\s*reported = true;\s*setVoiceMsg\(msg\);/, "report sets the message once per generation and ignores superseded generations");
	assert.match(body, /setVoiceMsg\(msg\);\s*if \(options\.onFailure\) options\.onFailure\(\);\s*else if \(settleConversation\(\)\) exitConversation\(\);/, "a terminal playback failure fails its sequence (onFailure) or, by default, settles and exits Conversation");
	assert.match(fnBody("failSpeechSequence"), /invalidateSpeechSequence\(\);\s*if \(settleConversation\(\)\) exitConversation\(\);/, "failSpeechSequence invalidates the sequence, then settles (exactly once) and exits");
	assert.doesNotMatch(body, /appState.cachedSpeech/, "playBytes itself never caches a chunk; only a complete sequence is cached");
	assert.doesNotMatch(body, /stopSpeech[(][)]/, "internal playback transitions pause the element without invalidating their own sequence");
	assert.match(body, /e\.name === "NotAllowedError"/, "a real autoplay block is recognised");
	assert.match(body, /report\("Playback was blocked\."\);/, "exact blocked message for NotAllowedError goes through report");
	assert.match(body, /report\(`Playback failed \(\$\{\(e && e\.name\) \|\| "error"\}\)\.`\);/, "other play() errors get the generic playback-failure message naming the error, via report");
	// FLIP (chunked player): the element pause is pauseSpeechElement (stopSpeech would invalidate the
	// playing chunk's own sequence), and a sequence chunk's onEnded replaces the default advance —
	// a single-chunk sequence's onEnded ends in advanceConversation, so the degenerate case is unchanged.
	// FLIP (conversation mode): onended still only stops speech for the current (un-superseded) generation,
	// and now also advances the conversation loop from that settled playback.
	assert.match(body, /appState.audioEl\.onended = \(\) => \{ if \(gen === appState.playSeq && cgen === appState.convoGen\) \{ pauseSpeechElement\(\); if \(options\.onEnded\) options\.onEnded\(\); else advanceConversation\(\); \} \};/, "onended only pauses and advances Conversation for the appState.current generation, via onEnded for sequence chunks");
	assert.match(body, /appState.audioEl\.onerror = \(\) => report\("Playback failed\."\);/, "onerror goes through report so it and a play() rejection cannot both message");
});

test("speakText checks the cache before sending and arms the watchdog only on a live socket", () => {
	const body = fnBody("speakText");
	assert.match(body, /function speakText\(text, auto = false\) \{/, "speakText takes the auto flag, defaulting to false");
	assert.match(body, /const chunks = splitSpeechChunks\(clean, SPEECH_CHUNK_CHARS\);/, "speakText splits the cleaned text into chunk-player sequences");
		// PR7-3 flip: declaration moved app.js -> state.js.
	assert.match(stateJs, /const SPEECH_CHUNK_CHARS = 1000;/, "the chunk size constant is 1000 chars (state.js)");
	assert.match(body, /if \(appState.cachedSpeech && appState.cachedSpeech\.text === clean && Array\.isArray\(appState.cachedSpeech\.samples\) && appState.cachedSpeech\.samples\.length === chunks\.length\) \{[\s\S]*?playSpeechChunk\(state, 0\);/, "cached speech for the same text replays through the chunk player (zero sends) without a request");
	const cacheAt = body.indexOf("appState.cachedSpeech.text === clean");
	const pendingAt = body.indexOf("if (appState.ttsPending) {");
	const lateAt = body.indexOf("if (appState.ttsLate && appState.pendingText) {");
	const sendAt = body.indexOf("return sendSpeechChunk(state, 0);");
	assert.ok(cacheAt >= 0 && pendingAt > cacheAt && lateAt > pendingAt && sendAt > lateAt, "the cache check, then the pending/late guards, all come before the first chunk send");
	// FLIP (chunked player, Card 3): the word voice-tts now appears in speakText's one-outstanding
	// invariant comment (pinned by the no-request-id assert below), so pin the send itself instead:
	// speakText performs no ws.send; every chunk send lives in sendSpeechChunk.
	assert.doesNotMatch(body, /appState.ws\.send[(]/, "speakText itself sends nothing; chunk sends live in sendSpeechChunk");
	// V0-2 flip: chunk sends now go through sendVoiceTts (voice socket) instead of sendMsg on the main socket.
	assert.match(fnBody("sendSpeechChunk"), /sendVoiceTts\(state\.chunks\[index\]\)/, "sendSpeechChunk sends one chunk via sendVoiceTts on the voice socket");
	// FLIP (conversation mode): speakText now reports started/refused with true/false (manual callers ignore
	// it; the auto-read Conversation branch exits on false). The refusal messages themselves are unchanged.
	// FLIP (conversation dead-end fix, Card 1): the one-outstanding-voice-tts invariant behind the
	// guards below is now documented in speakText — WS responses carry no request id, so two
	// outstanding requests would be indistinguishable. Guard behavior/messages are unchanged.
	assert.match(body, /no request id/, "speakText documents the load-bearing one-outstanding invariant (WS responses carry no request id)");
	assert.match(body, /if \(appState.ttsPending\) \{\s*if \(!auto\) setVoiceMsg\("Still reading the previous reply\u2026"\);\s*return false;\s*\}/, "a second speak while one is pending is refused (message only for non-auto playback)");
	assert.match(body, /if \(appState.ttsLate && appState.pendingText\) \{\s*if \(!auto\) setVoiceMsg\("The previous reply is still finishing\."\);\s*return false;\s*\}/, "a late outstanding request is not overwritten either (message only for non-auto playback)");
	assert.match(body, /if \(!appState.ws \|\| appState.ws\.readyState !== WebSocket\.OPEN\) \{/, "speakText refuses to send on a socket that is not open");
	// FLIP (chunked player, Card 3): the send-failure catch and the watchdog moved from speakText to
	// sendSpeechChunk, re-armed per chunk; the pins are unchanged apart from the owning function.
	const sendBody = fnBody("sendSpeechChunk");
	assert.match(sendBody, /if \(appState.ttsPending\) return false;/, "sendSpeechChunk refuses to send while a chunk is outstanding (at most one voice-tts)");
	assert.match(sendBody, /catch \{\s*appState.ttsGen\+\+;\s*if \(appState.ttsTimer\) clearTimeout\(appState.ttsTimer\);\s*appState.ttsTimer = null;/, "a failed appState.ws.send supersedes the generation and clears any watchdog timer");
	assert.match(sendBody, /appState.ttsTimer = setTimeout\(\(\) => \{/, "sendSpeechChunk arms the per-chunk watchdog timer");
	assert.match(sendBody, /if \(gen !== appState.ttsGen\) return;/, "the watchdog ignores a superseded request");
	assert.match(sendBody, /Reading\u2026 took too long\./, "the watchdog fires its took-too-long message");
	assert.doesNotMatch(sendBody, /Click Read aloud/, "watchdog message carries no dead button-retry clause");
	assert.match(sendBody, /\}, SPEAK_TIMEOUT_MS\);/, "the watchdog timer is armed with SPEAK_TIMEOUT_MS");
		// PR7-3 flip: declaration moved app.js -> state.js.
	assert.match(stateJs, /const SPEAK_TIMEOUT_MS = 390_000;/, "the watchdog timeout constant is defined (state.js)");
	assert.match(fnBody("maybeReadAloud"), /speakText\(text, true\);/, "auto-read passes auto=true so a refused second reply stays quiet");
	// FLIP (conversation mode): the gate is convoOn (Conversation pressed) in place of the removed checkbox;
	// the tts-on requirement and the no-voice-on pin below are unchanged.
	assert.match(fnBody("maybeReadAloud"), /step\.speak && appState.convoOn &&/, "auto-read in Conversation mode only while the toggle is on");
	assert.match(fnBody("maybeReadAloud"), /classList\.contains\("tts-on"\)/, "auto-read requires TTS (tts-on), not merely either voice service (voice-on)");
	assert.doesNotMatch(fnBody("maybeReadAloud"), /voice-on/, "maybeReadAloud no longer gates on voice-on (TTS-only when STT is on alone)");
});

// FLIP (conversation dead-end fix, Card 1): voiceBusy is split — onclose resets the STT wait via
// sttPending (and clears any retired-outstanding marker, since a dead socket delivers nothing).
test("resetSocketState (dead socket) clears the speak watchdog timer and resets appState.sttPending/retired state", () => {
	// PR7-4 flip: the onclose body is resetSocketState() in app.js now (api.js invokes it via initApi onClose);
	// same body slice, same needles.
	const start = src.indexOf("function resetSocketState() {");
	assert.ok(start >= 0, "resetSocketState exists in public/app.js");
	const next = src.indexOf("initApi({", start);
	const body = src.slice(start, next < 0 ? undefined : next);
	assert.match(body, /appState.ttsGen\+\+;/, "onclose supersedes any in-flight speak watchdog");
	assert.match(body, /if \(appState.ttsTimer\) clearTimeout\(appState.ttsTimer\);/, "onclose clears the watchdog timer");
	assert.match(body, /appState.ttsTimer = null;/, "onclose nulls the watchdog timer");
	assert.match(body, /if \(appState.ttsPending\) \{\s*appState.ttsPending = false;\s*setVoiceMsg\("Connection lost while reading\."\);\s*\}/, "onclose clears a pending TTS wait with the connection-lost message");
	assert.match(body, /const wasTtsPending = appState.ttsPending;/, "onclose captures whether a TTS wait was outstanding before clearing it, so the two message variants stay exclusive");
	assert.match(body, /if \(!appState.ttsPending && appState.sttPending\) \{\s*appState.sttPending = false;\s*if \(!wasTtsPending\) setVoiceMsg\(""\);\s*\}/, "onclose also resets an in-flight STT wait that a dead socket will never answer, but only sets the empty message when the lost-while-reading message was not set (both waits outstanding)");
	assert.match(body, /appState.ttsLate = false;\s*appState.pendingText = null;\s*appState.pendingSpeechTag = "";\s*appState.pendingSpeechVoiceKey = "";\s*appState.retiredTtsGen = null;/, "onclose clears late/pending speech (and its emotion tag and voice key) and any retired-outstanding marker");
	assert.match(body, /appState.pendingBlockedPlay = null;/, "onclose also clears any gesture-resume retention (a dead socket leaves no blocked chunk to resume)");
	assert.doesNotMatch(body, /voiceBusy/, "onclose no longer touches the removed overloaded voiceBusy flag");
});

// FLIP (conversation dead-end fix, Card 1): voice-text clears only the STT wait (sttPending), and
// startListening no longer refuses during playback/TTS — it stops speech and retires the
// outstanding TTS, then listens (barge-in at entry too).
test("the voice-text handler clears only appState.sttPending, and startListening retires speech instead of refusing during one", () => {
	// PR7-5 flip (same-strength): dispatch is HANDLERS + named handler fns now; anchors are fn names.
	const vtStart = src.indexOf("function onVoiceTextMessage(msg)");
	assert.ok(vtStart >= 0, "voice-text handler exists");
	const vtNext = src.indexOf("function onVoiceAudioMessage(msg)", vtStart);
	const vtBody = src.slice(vtStart, vtNext < 0 ? undefined : vtNext);
	assert.doesNotMatch(vtBody, /finishVoiceWait\(\);/, "voice-text must not retire the TTS watchdog/pending state");
	assert.match(vtBody, /appState.sttPending = false;/, "voice-text clears the STT wait (appState.sttPending) unconditionally");
	assert.doesNotMatch(vtBody, /voiceBusy/, "voice-text no longer touches the removed overloaded voiceBusy flag");
	assert.doesNotMatch(vtBody, /appState.ttsPending = false/, "voice-text never clears a TTS wait");
	assert.match(vtBody, /setVoiceMsg\(""\);/, "voice-text still clears the voice message");
	assert.match(vtBody, /input\.value = msg\.text;/, "voice-text still fills the input");
	// FLIP (Conversation STOP trap): the mic handler is now startListening() plus the convoBtn toggle. The
	// recording-exit branch is pinned on the toggle (its literal first statement, see below); the guards
	// live in startListening, before getUserMedia, so entry, advance and re-listen all behave the same
	// way. (Card 1 then flipped the
	// playback/TTS refusal pins below to retire-and-proceed.)
	// V0-1 flip (same-strength): startListening moved to capture.js and refreshConvoBtn to
	// conversation.js, so the cross-file ordering pin becomes: the app.js wiring that brings
	// startListening into scope precedes the convoBtn.onclick registration that calls it.
	const listenStart = captureSrc.indexOf("async function startClipListening() {"); // L1 flip: guards/retire pins live in the clip entry (dispatcher delegates to it)
	assert.ok(listenStart >= 0, "startListening exists");
	const handlerStart = src.indexOf("convoBtn.onclick = async () => {");
	const wiringAt = src.indexOf("const { startListening } = capture;");
	assert.ok(wiringAt >= 0, "the capture wiring that brings startListening into scope exists");
	assert.ok(handlerStart > wiringAt, "convoBtn handler follows the capture wiring that brings startListening into scope");
	const captureReturnAt = captureSrc.indexOf("\nreturn { startListening, handleTurnClosed, startBargeTurn, discardBargeTurn };", listenStart); // MUTE-PTT-REMOVE flip: factory return shrank (pttPress/pttRelease/setMuted deleted with the features)
	assert.ok(captureReturnAt > listenStart, "startListening is followed by the capture factory return");
	const listenBody = captureSrc.slice(listenStart, captureReturnAt);
	const handlerNext = src.indexOf("\n// File uploads.", handlerStart);
	const handlerBody = src.slice(handlerStart, handlerNext < 0 ? undefined : handlerNext);
	assert.ok(handlerBody.trimStart().startsWith("convoBtn.onclick = async () => {\n\tif (appState.micStop) { exitConversation(\"Conversation stopped: the current recording was discarded.\"); return; }"), "a recording tap (appState.micStop set) is the toggle's literal first statement and exits/discards the clip, so Stop always ends the conversation");
	assert.doesNotMatch(handlerBody, /if \(appState.micStop\) return appState.micStop\(\);/, "a recording tap no longer sends the turn via a bare appState.micStop() return");
	const stopAt = handlerBody.indexOf('if (appState.micStop) { exitConversation("Conversation stopped: the current recording was discarded."); return; }');
	const listenCallAt = handlerBody.indexOf("startListening()");
	assert.ok(stopAt >= 0 && listenCallAt > stopAt, "the toggle checks the recording-exit branch before it ever starts listening");
	const sttGuardAt = listenBody.indexOf("if (appState.sttPending) {");
	const retireAt = listenBody.indexOf("retirePendingSpeech();");
	const gumAt = listenBody.indexOf("stream = await openMicStream();"); // L1 flip: shared mic helper (constraints pinned in conversation-mode.test.ts)
	assert.ok(sttGuardAt >= 0 && gumAt > sttGuardAt, "the appState.sttPending guard comes before the mic is opened");
	assert.ok(retireAt >= 0 && gumAt > retireAt, "retirePendingSpeech (barge-in) comes before the mic is opened");
	assert.match(listenBody, /if \(\(appState.replyEl && !appState.replyEl\.paused\) \|\| appState.ttsPending \|\| appState.ttsLate\) \{\s*stopSpeech\(\);\s*retirePendingSpeech\(\);\s*\}/, "playing/pending speech is stopped and retired, then listening proceeds");
	assert.doesNotMatch(listenBody, /setVoiceMsg\("Still reading the previous reply\u2026"\)/, "starting to listen during TTS is no longer refused with the still-reading message");
	assert.doesNotMatch(listenBody, /voiceBusy/, "startListening guards on appState.sttPending, not the removed voiceBusy flag");
});

test("voiceOn takes both per-service flags and toggles voice-on/tts-on/stt-on", () => {
	const body = fnBody("voiceOn");
	assert.match(body, /function voiceOn\(ttsAvailable, sttAvailable\) \{/,
		"voiceOn signature is (ttsAvailable, sttAvailable)");
	assert.match(body, /classList\.toggle\("voice-on", ttsAvailable === true \|\| sttAvailable === true\)/,
		"voice-on is on when either service is on (the #audiomsg chat-status gating)");
	assert.match(body, /classList\.toggle\("tts-on", ttsAvailable === true\)/, "tts-on only when TTS is on");
	assert.match(body, /classList\.toggle\("stt-on", sttAvailable === true\)/, "stt-on only when STT is on");
	// FLIP (conversation mode): the button is hidden unless BOTH voice services are on (it needs both).
	assert.match(body, /convoBtn\.hidden = !\(ttsAvailable === true && sttAvailable === true\);/, "Conversation button hidden unless TTS and STT are both on");
	// FLIP (chunked player, Card 3): TTS-off now also stops speech (invalidating any chunk sequence)
	// before clearing the cache \u2014 stronger than the old cache-only clear, same clear point.
	assert.match(body, /if \(!ttsAvailable\) \{ stopSpeech\(\); appState.cachedSpeech = null; \}/, "voiceOn stops speech and clears the cached clip only when TTS turns off");
});

test("saving a new voice address clears the cached clip, ordinary voice status does not", () => {
	const start = src.indexOf("function onVoiceMessage(msg)");
	assert.ok(start >= 0, "voice status branch exists");
	const next = src.indexOf("function onVoiceTextMessage(msg)", start);
	const body = src.slice(start, next < 0 ? undefined : next);
	assert.match(body, /voiceOn\(msg\.ttsAvailable, msg\.sttAvailable\);/, "the voice handler passes both per-service flags to voiceOn");
	// FLIP (review finding 1): the save-complete clear now stops speech first (mirroring voiceOn's TTS-off
	// shape) so a mid-sequence prefetch cannot be sent to the new voice server or re-store a mixed-voice
	// sequence into the just-cleared cache; the clear still happens only on a completed save with TTS on.
	assert.match(body, /if \(appState.audioSaving\) \{\s*appState.audioSaving = false;\s*if \(msg\.ttsAvailable\) \{ stopSpeech\(\); appState.cachedSpeech = null; \}/, "on a completed save with TTS available, speech is stopped (sequence invalidated) BEFORE the cache is cleared");
	assert.ok(body.indexOf("stopSpeech();") < body.indexOf("appState.cachedSpeech = null;"), "stopSpeech precedes the cache clear at the save-complete site");
	assert.match(body, /formStatus\(audioUrlMsg, `Saved\. Text-to-speech \$\{msg\.ttsAvailable \? "on" : "off"\}, speech-to-text \$\{msg\.sttAvailable \? "on" : "off"\}\.`, "ok"\);/, "the saved message reflects the per-service state (PR1-2: written via formStatus)");
	// FLIP (chunked player, Card 3): same voiceOn shape as above (stopSpeech, then clear the cache).
	assert.match(fnBody("voiceOn"), /if \(!ttsAvailable\) \{ stopSpeech\(\); appState.cachedSpeech = null; \}/, "voiceOn still stops speech and clears the cache only when TTS turns off");
});

test("stopSpeech keeps the shared element and does not clear appState.cachedSpeech", () => {
	// FLIP (chunked player, Card 3): stopSpeech delegates the element pause/release to
	// pauseSpeechElement and first invalidates the chunk sequence (a stop must end the sequence,
	// not just the element); internal transitions use pauseSpeechElement directly so they cannot
	// invalidate their own sequence. Neither clears cachedSpeech \u2014 voiceOn (TTS off) does.
	const body = fnBody("stopSpeech");
	assert.match(body, /invalidateSpeechSequence\(\);\s*pauseSpeechElement\(\);/, "stopSpeech invalidates the chunk sequence, then delegates to pauseSpeechElement");
	assert.doesNotMatch(body, /appState.audioEl = null/);
	assert.doesNotMatch(body, /appState.cachedSpeech/, "stopSpeech leaves the cached clip for instant replay");
	const pauseBody = fnBody("pauseSpeechElement");
	assert.match(pauseBody, /appState.audioEl\.pause\(\);/, "pauseSpeechElement pauses the shared element");
	assert.match(pauseBody, /appState.audioUrl = null;/, "pauseSpeechElement (via stopSpeech) still releases the blob URL");
	assert.doesNotMatch(pauseBody, /appState.cachedSpeech/, "pauseSpeechElement does not clear the cached clip");
	assert.match(fnBody("voiceOn"), /if \(!ttsAvailable\) \{ stopSpeech\(\); appState.cachedSpeech = null; \}/, "voiceOn, not stopSpeech, clears the cache when TTS turns off");
});

// Card 4 (gesture-resume): capture-phase pointerdown/keydown/touchend listeners are registered
// exactly once near unlockAudio (passive, never preventDefault), and the handler no-ops unless a
// blocked conversation chunk is waiting on a still-valid sequence; it then unlocks and replays the
// retained chunk through the normal playSpeechChunk path.
test("Card 4 gesture-resume listeners: registered once near unlockAudio, capture+passive, handler guards and replay order", () => {
		// PR7-3 flip: declaration moved app.js -> state.js.
	assert.match(stateJs, /gestureResumeArmed: false,/, "the gesture-resume armed flag exists (appState container)");
		// PR7-3 flip: declaration moved app.js -> state.js.
	assert.match(stateJs, /pendingBlockedPlay: null,/, "the blocked-play retention exists (appState container)");
	const arm = fnBody("armGestureResumeListeners");
	assert.match(arm, /if \(appState.gestureResumeArmed\) return;\s*appState.gestureResumeArmed = true;/, "registration is guarded by the armed flag");
	assert.match(arm, /for \(const type of \["pointerdown", "keydown", "touchend"\]\) document\.addEventListener\(type, resumeBlockedPlayOnGesture, \{ capture: true, passive: true \}\);/, "pointerdown/keydown/touchend are registered capture-phase and passive");
	assert.equal([...voiceSrc.matchAll(/addEventListener\(type, resumeBlockedPlayOnGesture/g)].length, 1, "the gesture listener is registered in exactly one place");
	const unlockAt = playerSrc.indexOf("function unlockAudio()");
	const armCallAt = playerSrc.indexOf("armGestureResumeListeners();", unlockAt);
	// PR7-3 flip: notifyBox const moved to state.js (evaluated before app.js by import order), so the
	// cross-file ordering pin becomes: registration call after unlockAudio in app.js + notifyBox in state.js.
	// V0-1 flip (same-strength): unlockAudio/armGestureResumeListeners moved to player.js, so the
	// ordering pin slices player.js (factory-end registration call after the unlockAudio definition).
	assert.ok(unlockAt >= 0 && armCallAt > unlockAt, "the registration call sits immediately by unlockAudio");
	assert.ok(stateJs.includes('export const notifyBox = /** @type {HTMLInputElement | null} */ (document.getElementById("notify"));'), "notification elements are grabbed in state.js (CJ1 flip: typed cast)");
	const handler = fnBody("resumeBlockedPlayOnGesture");
	assert.ok(handler.startsWith('function resumeBlockedPlayOnGesture(e) {\n\tif (e?.target instanceof Element && e.target.closest("#convo")) return;'), "the handler's literal first statement ignores #convo-targeted gestures (Element-guarded closest), so a Conversation tap never resumes or clears a retained block");
	const convoExclusionAt = handler.indexOf('e.target.closest("#convo")');
	const pendingClearAt = handler.indexOf("appState.pendingBlockedPlay = null");
	assert.ok(convoExclusionAt >= 0 && pendingClearAt > convoExclusionAt, "the #convo exclusion precedes any appState.pendingBlockedPlay clearing, so retention survives a #convo tap");
	assert.doesNotMatch(handler + arm, /preventDefault/, "the gesture path never prevents default");
	assert.match(handler, /if \(!appState.pendingBlockedPlay \|\| !appState.convoOn\) return;/, "the handler no-ops unless a blocked chunk is retained and Conversation is on");
	assert.match(handler, /if \(appState.replyEl && !appState.replyEl\.paused\) return;/, "the handler no-ops while the reply element is playing (unlockAudio already guards the same way)");
	assert.match(handler, /if \(!isValidSpeechSequence\(state\) \|\| state\.gen !== blocked\.seqGen \|\| state\.playGen !== blocked\.playGen/, "the handler re-checks the blocked sequence is still valid (sequence gen and play generation)");
	assert.match(handler, /appState.pendingBlockedPlay = null;\s*state\.gestureResumed = true;/, "the handler consumes the retention and marks the sequence gesture-resumed before replaying");
	const unlockCallAt = handler.indexOf("unlockAudio();");
	const replayAt = handler.indexOf("playSpeechChunk(state, blocked.index);");
	assert.ok(unlockCallAt >= 0 && replayAt > unlockCallAt, "the handler unlocks audio before replaying the retained chunk through playSpeechChunk");
});

// Card 4 (gesture-resume): a NotAllowedError on a CONVERSATION (auto) sequence retains the blocked
// chunk (phase stays speaking, no settle/exit) with a tap-anywhere message; the resumed chunk's
// onended continues the sequence via advanceSpeechPlayback. A second block terminally fails the
// sequence. Manual playback keeps today's exact blocked message and failure path.
test("Card 4 blocked conversation play: retain with tap-anywhere message (no exit on first block), resume continues the sequence, second block is terminal, manual block unchanged", () => {
	const body = fnBody("playBytes");
	const onBlockedAt = body.indexOf("options.onBlocked()");
	const blockedReportAt = body.indexOf('report("Playback was blocked.");');
	assert.ok(onBlockedAt >= 0 && blockedReportAt > onBlockedAt, "the NotAllowedError path first offers the block to onBlocked retention, then falls through to today's blocked report");
	const retainedSlice = body.slice(body.indexOf('e.name === "NotAllowedError"'), blockedReportAt);
	assert.match(retainedSlice, /if \(retained\) \{ reported = true; return; \}/, "a retained block returns without reporting or failing the sequence");
	assert.doesNotMatch(retainedSlice, /settleConversation|exitConversation|failSpeechSequence/, "the first block of a conversation sequence does NOT settle/exit/fail (retention instead)");
	const retain = fnBody("retainBlockedPlay");
	assert.match(retain, /if \(!state\.auto \|\| state\.gestureResumed \|\| !isValidSpeechSequence\(state\)\) return false;/, "retention declines manual sequences, already-gesture-resumed sequences, and invalidated sequences");
	assert.match(retain, /appState.pendingBlockedPlay = \{ state, seqGen: state\.gen, index, playGen: state\.playGen, cgen: appState.convoGen \};/, "retention stores the sequence state with its sequence/play/conversation generations and the chunk index (bytes stay in player state)");
	assert.match(retain, /setVoiceMsg\("Playback blocked by the browser \u2014 tap anywhere to continue\."\);/, "retention sets the tap-anywhere continue message");
	assert.doesNotMatch(retain.slice(retain.indexOf("if (!state.auto")), /appState.convoPhase\s*=|settleConversation|exitConversation|failSpeechSequence/, "retention leaves the phase speaking and never settles/exits/fails (code after the explanatory comment)");
	assert.match(fnBody("newSpeechSequenceState"), /gestureResumed: false/, "each sequence starts without a gesture-resume consumed");
	// FLIP (S1b): playSpeechChunk now dispatches (worklet by default, element on init failure);
	// the element chunk player offers its blocks to retainBlockedPlay exactly as before, and the
	// worklet starter offers a suspended-context block to the same retention (same-strength).
	assert.match(fnBody("playSpeechChunk"), /sinkMode === "worklet"/, "playSpeechChunk dispatches to the worklet starter by default (S1b)");
	assert.match(fnBody("startWorkletChunk"), /const retained = retainBlockedPlay\(state, index\);/, "worklet chunk playback offers a suspended-context block to retainBlockedPlay");
	assert.match(fnBody("playElementChunk"), /onBlocked: \(\) => retainBlockedPlay\(state, index\),/, "element chunk playback offers its blocks to retainBlockedPlay");
	assert.match(fnBody("playElementChunk"), /onEnded: \(\) => advanceSpeechPlayback\(state, index\),/, "the replayed chunk's onended continues the sequence through advanceSpeechPlayback (buffered next chunk stays buffered)");
	// Second block terminal: a gesture-resumed sequence is declined by retainBlockedPlay, so the
	// replay's NotAllowedError reaches report below and fails the sequence exactly as today.
	const handler = fnBody("resumeBlockedPlayOnGesture");
	assert.match(handler, /state\.gestureResumed = true;/, "replaying sets gestureResumed, so a second block of the resumed chunk is declined and fails terminally via report -> onFailure -> failSpeechSequence");
	assert.match(body, /report\("Playback was blocked\."\);/, "non-auto (and terminally re-blocked) playback keeps today's exact blocked message");
	assert.match(body, /setVoiceMsg\(msg\);\s*if \(options\.onFailure\) options\.onFailure\(\);\s*else if \(settleConversation\(\)\) exitConversation\(\);/, "a declined block still goes through report's settle/exit failure path unchanged");
	assert.match(fnBody("failSpeechSequence"), /invalidateSpeechSequence\(\);\s*if \(settleConversation\(\)\) exitConversation\(\);/, "the terminal second block fails the sequence (settle exactly once, exit) via failSpeechSequence");
	// Retention clears: invalidation/supersede, exitConversation, and ws.onclose.
	assert.match(fnBody("invalidateSpeechSequence"), /appState.pendingBlockedPlay = null;/, "invalidateSpeechSequence clears the retention (supersede/stop leave nothing to resume)");
	assert.match(fnBody("exitConversation"), /appState.pendingBlockedPlay = null;/, "exitConversation clears the retention");
	// PR7-4 flip: onclose body is resetSocketState() in app.js now.
	const oncloseStart = src.indexOf("function resetSocketState() {");
	assert.ok(oncloseStart >= 0 && src.slice(oncloseStart, src.indexOf("initApi({", oncloseStart)).includes("appState.pendingBlockedPlay = null;"), "resetSocketState (dead socket) clears the retention");
});
