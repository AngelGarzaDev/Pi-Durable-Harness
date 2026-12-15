// Read aloud reliability (public/app.js): one reply element, unlocked by the click that starts Conversation
// or presses Read aloud; playWav/playBytes guard superseded generations and report playback failures, and
// speakText caches audio and arms a watchdog. Static checks of the source, in the style of tests/chat-stats.test.ts.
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

test("the Conversation button and the Read aloud button both unlock audio on the click", () => {
	// FLIP (conversation mode): the checkbox onchange unlock pin is gone with the checkbox; the Conversation
	// entry click now unlocks first, synchronously, before startListening collects the entry recording.
	assert.match(src, /convoBtn\.onclick = async \(\) => \{[\s\S]*?unlockAudio\(\);\s*const started = await startListening\(\);/, "Conversation entry unlocks on the click before listening");
	assert.match(src, /b\.onclick = \(\) => \{\s*unlockAudio\(\);\s*speakText\(text\);\s*\};/, "Read aloud button unlocks before speaking");
});

// FLIP (chunked TTS player, Card 3): playWav is gone. Base64 decoding now happens when a chunk's
// voice-audio lands in handleSpeechAudio (the bytes must be buffered for later chunks and for the
// complete-sequence cache), allocating the sequence's one playSeq on a first-chunk decode failure
// exactly as playWav allocated its generation before decoding.
test("handleSpeechAudio decodes inside try/catch, buffers the chunk bytes and allocates one playSeq per sequence", () => {
	const body = fnBody("handleSpeechAudio");
	assert.doesNotMatch(src, /function playWav[(]/, "the single-clip playWav wrapper is replaced by the chunk player");
	assert.match(body, /if [(]state[.]playGen === null[)] state[.]playGen = [\+][\+]playSeq;/, "one playSeq is allocated per sequence at its first playback/decode");
	assert.match(body, /let bytes;\s*try \{\s*bytes = Uint8Array\.from\(atob\(audio\), \(c\) => c\.charCodeAt\(0\)\);/, "base64 decoding is inside try");
	assert.match(body, /catch \{\s*if [(]state[.]playGen === null[)] state[.]playGen = [\+][\+]playSeq;[\s\S]*?setVoiceMsg[(]"The speech server returned audio this browser could not play[.]"[)];\s*failSpeechSequence[(]state[)];/, "undecodable audio gets the cannot-play message and fails the sequence (settle+exit inside failSpeechSequence)");
	assert.match(body, /state\.bytes\[expected\] = bytes;/, "decoded chunk bytes are buffered at their send-order index");
	assert.match(body, /state\.playingIndex < 0 && state\.nextToPlay === expected\) playSpeechChunk\(state, expected\);/, "a landed chunk starts playing only when the player is waiting for exactly it (otherwise it stays buffered)");
});

test("playBytes reuses the unlocked element, guards superseded generations and reports playback failures", () => {
	const body = fnBody("playBytes");
	assert.match(body, /audioEl = replyEl;/, "reply plays through the unlocked element");
	assert.match(body, /audioEl\.src = audioUrl;/, "reply sets its own blob URL on that element");
	assert.doesNotMatch(body, /new Audio\(audioUrl\)/, "no new element per reply");
	assert.match(body, /let reported = false;/, "one reported flag per playBytes call");
	// FLIP (chunked player): with an onFailure option (every sequence chunk) a failure goes to
	// failSpeechSequence, which invalidates the sequence then does the same settle+exit; the
	// no-option default keeps the settle+exit below verbatim.
	// FLIP (conversation mode): report also ignores a playback superseded by a Conversation barge-in/exit
	// (cgen), and a failure report settles its generation and exits Conversation; message wording is unchanged.
	assert.match(body, /const report = \(msg\) => \{\s*if \(reported \|\| gen !== playSeq \|\| cgen !== convoGen\) return;\s*reported = true;\s*setVoiceMsg\(msg\);/, "report sets the message once per generation and ignores superseded generations");
	assert.match(body, /setVoiceMsg\(msg\);\s*if \(options\.onFailure\) options\.onFailure\(\);\s*else if \(settleConversation\(\)\) exitConversation\(\);/, "a terminal playback failure fails its sequence (onFailure) or, by default, settles and exits Conversation");
	assert.match(fnBody("failSpeechSequence"), /invalidateSpeechSequence\(\);\s*if \(settleConversation\(\)\) exitConversation\(\);/, "failSpeechSequence invalidates the sequence, then settles (exactly once) and exits");
	assert.doesNotMatch(body, /cachedSpeech/, "playBytes itself never caches a chunk; only a complete sequence is cached");
	assert.doesNotMatch(body, /stopSpeech[(][)]/, "internal playback transitions pause the element without invalidating their own sequence");
	assert.match(body, /e\.name === "NotAllowedError"/, "a real autoplay block is recognised");
	assert.match(body, /report\("Playback was blocked\. Click Read aloud on this reply to play it\."\);/, "exact blocked message for NotAllowedError goes through report");
	assert.match(body, /report\(`Playback failed \(\$\{\(e && e\.name\) \|\| "error"\}\)\. Click Read aloud to try again\.`\);/, "other play() errors get the generic playback-failure message naming the error, via report");
	// FLIP (chunked player): the element pause is pauseSpeechElement (stopSpeech would invalidate the
	// playing chunk's own sequence), and a sequence chunk's onEnded replaces the default advance —
	// a single-chunk sequence's onEnded ends in advanceConversation, so the degenerate case is unchanged.
	// FLIP (conversation mode): onended still only stops speech for the current (un-superseded) generation,
	// and now also advances the conversation loop from that settled playback.
	assert.match(body, /audioEl\.onended = \(\) => \{ if \(gen === playSeq && cgen === convoGen\) \{ pauseSpeechElement\(\); if \(options\.onEnded\) options\.onEnded\(\); else advanceConversation\(\); \} \};/, "onended only pauses and advances Conversation for the current generation, via onEnded for sequence chunks");
	assert.match(body, /audioEl\.onerror = \(\) => report\("Playback failed\. Click Read aloud to try again\."\);/, "onerror goes through report so it and a play() rejection cannot both message");
});

test("speakText checks the cache before sending and arms the watchdog only on a live socket", () => {
	const body = fnBody("speakText");
	assert.match(body, /function speakText\(text, auto = false\) \{/, "speakText takes the auto flag, defaulting to false");
	assert.match(body, /const chunks = splitSpeechChunks\(clean, SPEECH_CHUNK_CHARS\);/, "speakText splits the cleaned text into chunk-player sequences");
	assert.match(src, /const SPEECH_CHUNK_CHARS = 1000;/, "the chunk size constant is 1000 chars");
	assert.match(body, /if \(cachedSpeech && cachedSpeech\.text === clean && Array\.isArray\(cachedSpeech\.bytes\) && cachedSpeech\.bytes\.length === chunks\.length\) \{[\s\S]*?playSpeechChunk\(state, 0\);/, "cached speech for the same text replays through the chunk player (zero sends) without a request");
	const cacheAt = body.indexOf("cachedSpeech.text === clean");
	const pendingAt = body.indexOf("if (ttsPending) {");
	const lateAt = body.indexOf("if (ttsLate && pendingText) {");
	const sendAt = body.indexOf("return sendSpeechChunk(state, 0);");
	assert.ok(cacheAt >= 0 && pendingAt > cacheAt && lateAt > pendingAt && sendAt > lateAt, "the cache check, then the pending/late guards, all come before the first chunk send");
	// FLIP (chunked player, Card 3): the word voice-tts now appears in speakText's one-outstanding
	// invariant comment (pinned by the no-request-id assert below), so pin the send itself instead:
	// speakText performs no ws.send; every chunk send lives in sendSpeechChunk.
	assert.doesNotMatch(body, /ws\.send[(]/, "speakText itself sends nothing; chunk sends live in sendSpeechChunk");
	assert.match(fnBody("sendSpeechChunk"), /ws\.send\(JSON\.stringify\(\{ type: "voice-tts", text: state\.chunks\[index\] \}\)\)/, "sendSpeechChunk sends one chunk with the existing voice-tts shape");
	// FLIP (conversation mode): speakText now reports started/refused with true/false (manual callers ignore
	// it; the auto-read Conversation branch exits on false). The refusal messages themselves are unchanged.
	// FLIP (conversation dead-end fix, Card 1): the one-outstanding-voice-tts invariant behind the
	// guards below is now documented in speakText — WS responses carry no request id, so two
	// outstanding requests would be indistinguishable. Guard behavior/messages are unchanged.
	assert.match(body, /no request id/, "speakText documents the load-bearing one-outstanding invariant (WS responses carry no request id)");
	assert.match(body, /if \(ttsPending\) \{\s*if \(!auto\) setVoiceMsg\("Still reading the previous reply\u2026"\);\s*return false;\s*\}/, "a second speak while one is pending is refused (message only for a manual click)");
	assert.match(body, /if \(ttsLate && pendingText\) \{\s*if \(!auto\) setVoiceMsg\("The previous reply is still finishing\. Click Read aloud again in a moment\."\);\s*return false;\s*\}/, "a late outstanding request is not overwritten either (message only for a manual click)");
	assert.match(body, /if \(!ws \|\| ws\.readyState !== WebSocket\.OPEN\) \{/, "speakText refuses to send on a socket that is not open");
	// FLIP (chunked player, Card 3): the send-failure catch and the watchdog moved from speakText to
	// sendSpeechChunk, re-armed per chunk; the pins are unchanged apart from the owning function.
	const sendBody = fnBody("sendSpeechChunk");
	assert.match(sendBody, /if \(ttsPending\) return false;/, "sendSpeechChunk refuses to send while a chunk is outstanding (at most one voice-tts)");
	assert.match(sendBody, /catch \{\s*ttsGen\+\+;\s*if \(ttsTimer\) clearTimeout\(ttsTimer\);\s*ttsTimer = null;/, "a failed ws.send supersedes the generation and clears any watchdog timer");
	assert.match(sendBody, /ttsTimer = setTimeout\(\(\) => \{/, "sendSpeechChunk arms the per-chunk watchdog timer");
	assert.match(sendBody, /if \(gen !== ttsGen\) return;/, "the watchdog ignores a superseded request");
	assert.match(sendBody, /Reading\u2026 took too long\. Click Read aloud to try again\./, "the watchdog fires its took-too-long message");
	assert.match(sendBody, /\}, SPEAK_TIMEOUT_MS\);/, "the watchdog timer is armed with SPEAK_TIMEOUT_MS");
	assert.match(src, /const SPEAK_TIMEOUT_MS = 390_000;/, "the watchdog timeout constant is defined");
	assert.match(fnBody("maybeReadAloud"), /speakText\(text, true\);/, "auto-read passes auto=true so a refused second reply stays quiet");
	// FLIP (conversation mode): the gate is convoOn (Conversation pressed) in place of the removed checkbox;
	// the tts-on requirement and the no-voice-on pin below are unchanged.
	assert.match(fnBody("maybeReadAloud"), /step\.speak && convoOn &&/, "auto-read in Conversation mode only while the toggle is on");
	assert.match(fnBody("maybeReadAloud"), /classList\.contains\("tts-on"\)/, "auto-read requires TTS (tts-on), not merely either voice service (voice-on)");
	assert.doesNotMatch(fnBody("maybeReadAloud"), /voice-on/, "maybeReadAloud no longer gates on voice-on (TTS-only when STT is on alone)");
});

// FLIP (conversation dead-end fix, Card 1): voiceBusy is split — onclose resets the STT wait via
// sttPending (and clears any retired-outstanding marker, since a dead socket delivers nothing).
test("ws.onclose clears the speak watchdog timer and resets sttPending/retired state", () => {
	const start = src.indexOf("ws.onclose = () => {");
	assert.ok(start >= 0, "ws.onclose exists in public/app.js");
	const next = src.indexOf("ws.onmessage", start);
	const body = src.slice(start, next < 0 ? undefined : next);
	assert.match(body, /ttsGen\+\+;/, "onclose supersedes any in-flight speak watchdog");
	assert.match(body, /if \(ttsTimer\) clearTimeout\(ttsTimer\);/, "onclose clears the watchdog timer");
	assert.match(body, /ttsTimer = null;/, "onclose nulls the watchdog timer");
	assert.match(body, /if \(ttsPending\) \{\s*ttsPending = false;\s*setVoiceMsg\("Connection lost while reading\. Click Read aloud to try again\."\);\s*\}/, "onclose clears a pending TTS wait with the connection-lost message");
	assert.match(body, /const wasTtsPending = ttsPending;/, "onclose captures whether a TTS wait was outstanding before clearing it, so the two message variants stay exclusive");
	assert.match(body, /if \(!ttsPending && sttPending\) \{\s*sttPending = false;\s*if \(!wasTtsPending\) setVoiceMsg\(""\);\s*\}/, "onclose also resets an in-flight STT wait that a dead socket will never answer, but only sets the empty message when the lost-while-reading message was not set (both waits outstanding)");
	assert.match(body, /ttsLate = false;\s*pendingText = null;\s*retiredTtsGen = null;/, "onclose clears late/pending speech and any retired-outstanding marker");
	assert.doesNotMatch(body, /voiceBusy/, "onclose no longer touches the removed overloaded voiceBusy flag");
});

// FLIP (conversation dead-end fix, Card 1): voice-text clears only the STT wait (sttPending), and
// startListening no longer refuses during playback/TTS — it stops speech and retires the
// outstanding TTS, then listens (barge-in at entry too).
test("the voice-text handler clears only sttPending, and startListening retires speech instead of refusing during one", () => {
	const vtStart = src.indexOf('msg.type === "voice-text"');
	assert.ok(vtStart >= 0, "voice-text handler exists");
	const vtNext = src.indexOf('msg.type === "voice-audio"', vtStart);
	const vtBody = src.slice(vtStart, vtNext < 0 ? undefined : vtNext);
	assert.doesNotMatch(vtBody, /finishVoiceWait\(\);/, "voice-text must not retire the TTS watchdog/pending state");
	assert.match(vtBody, /sttPending = false;/, "voice-text clears the STT wait (sttPending) unconditionally");
	assert.doesNotMatch(vtBody, /voiceBusy/, "voice-text no longer touches the removed overloaded voiceBusy flag");
	assert.doesNotMatch(vtBody, /ttsPending = false/, "voice-text never clears a TTS wait");
	assert.match(vtBody, /setVoiceMsg\(""\);/, "voice-text still clears the voice message");
	assert.match(vtBody, /input\.value = msg\.text;/, "voice-text still fills the input");
	// FLIP (conversation mode): the mic handler is now startListening() plus the convoBtn toggle. Stop-first
	// is pinned on the toggle (its literal first statement); the guards live in startListening, before
	// getUserMedia, so entry, advance and re-listen all behave the same way. (Card 1 then flipped the
	// playback/TTS refusal pins below to retire-and-proceed.)
	const listenStart = src.indexOf("async function startListening() {");
	assert.ok(listenStart >= 0, "startListening exists");
	const handlerStart = src.indexOf("convoBtn.onclick = async () => {", listenStart);
	assert.ok(handlerStart > listenStart, "convoBtn handler follows startListening");
	const listenBody = src.slice(listenStart, handlerStart);
	const handlerNext = src.indexOf("\nfunction refreshConvoBtn()", handlerStart);
	const handlerBody = src.slice(handlerStart, handlerNext < 0 ? undefined : handlerNext);
	assert.ok(handlerBody.trimStart().startsWith("convoBtn.onclick = async () => {\n\tif (micStop) return micStop();"), "stopping a recording (micStop) is the toggle's literal first statement, so Stop always works");
	const stopAt = handlerBody.indexOf("if (micStop) return micStop();");
	const listenCallAt = handlerBody.indexOf("startListening()");
	assert.ok(stopAt >= 0 && listenCallAt > stopAt, "the toggle checks micStop before it ever starts listening");
	const sttGuardAt = listenBody.indexOf("if (sttPending) {");
	const retireAt = listenBody.indexOf("retirePendingSpeech();");
	const gumAt = listenBody.indexOf("getUserMedia({ audio: true })");
	assert.ok(sttGuardAt >= 0 && gumAt > sttGuardAt, "the sttPending guard comes before getUserMedia");
	assert.ok(retireAt >= 0 && gumAt > retireAt, "retirePendingSpeech (barge-in) comes before getUserMedia");
	assert.match(listenBody, /if \(\(replyEl && !replyEl\.paused\) \|\| ttsPending \|\| ttsLate\) \{\s*stopSpeech\(\);\s*retirePendingSpeech\(\);\s*\}/, "playing/pending speech is stopped and retired, then listening proceeds");
	assert.doesNotMatch(listenBody, /setVoiceMsg\("Still reading the previous reply\u2026"\)/, "starting to listen during TTS is no longer refused with the still-reading message");
	assert.doesNotMatch(listenBody, /voiceBusy/, "startListening guards on sttPending, not the removed voiceBusy flag");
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
	assert.match(body, /if \(!ttsAvailable\) \{ stopSpeech\(\); cachedSpeech = null; \}/, "voiceOn stops speech and clears the cached clip only when TTS turns off");
});

test("saving a new voice address clears the cached clip, ordinary voice status does not", () => {
	const start = src.indexOf('msg.type === "voice"');
	assert.ok(start >= 0, "voice status branch exists");
	const next = src.indexOf('msg.type === "voice-text"', start);
	const body = src.slice(start, next < 0 ? undefined : next);
	assert.match(body, /voiceOn\(msg\.ttsAvailable, msg\.sttAvailable\);/, "the voice handler passes both per-service flags to voiceOn");
	// FLIP (review finding 1): the save-complete clear now stops speech first (mirroring voiceOn's TTS-off
	// shape) so a mid-sequence prefetch cannot be sent to the new voice server or re-store a mixed-voice
	// sequence into the just-cleared cache; the clear still happens only on a completed save with TTS on.
	assert.match(body, /if \(audioSaving\) \{\s*audioSaving = false;\s*if \(msg\.ttsAvailable\) \{ stopSpeech\(\); cachedSpeech = null; \}/, "on a completed save with TTS available, speech is stopped (sequence invalidated) BEFORE the cache is cleared");
	assert.ok(body.indexOf("stopSpeech();") < body.indexOf("cachedSpeech = null;"), "stopSpeech precedes the cache clear at the save-complete site");
	assert.match(body, /audioUrlMsg\.textContent = `Saved\. Text-to-speech \$\{msg\.ttsAvailable \? "on" : "off"\}, speech-to-text \$\{msg\.sttAvailable \? "on" : "off"\}\.`;/, "the saved message reflects the per-service state");
	// FLIP (chunked player, Card 3): same voiceOn shape as above (stopSpeech, then clear the cache).
	assert.match(fnBody("voiceOn"), /if \(!ttsAvailable\) \{ stopSpeech\(\); cachedSpeech = null; \}/, "voiceOn still stops speech and clears the cache only when TTS turns off");
});

test("stopSpeech keeps the shared element and does not clear cachedSpeech", () => {
	// FLIP (chunked player, Card 3): stopSpeech delegates the element pause/release to
	// pauseSpeechElement and first invalidates the chunk sequence (a stop must end the sequence,
	// not just the element); internal transitions use pauseSpeechElement directly so they cannot
	// invalidate their own sequence. Neither clears cachedSpeech \u2014 voiceOn (TTS off) does.
	const body = fnBody("stopSpeech");
	assert.match(body, /invalidateSpeechSequence\(\);\s*pauseSpeechElement\(\);/, "stopSpeech invalidates the chunk sequence, then delegates to pauseSpeechElement");
	assert.doesNotMatch(body, /audioEl = null/);
	assert.doesNotMatch(body, /cachedSpeech/, "stopSpeech leaves the cached clip for instant replay");
	const pauseBody = fnBody("pauseSpeechElement");
	assert.match(pauseBody, /audioEl\.pause\(\);/, "pauseSpeechElement pauses the shared element");
	assert.match(pauseBody, /audioUrl = null;/, "pauseSpeechElement (via stopSpeech) still releases the blob URL");
	assert.doesNotMatch(pauseBody, /cachedSpeech/, "pauseSpeechElement does not clear the cached clip");
	assert.match(fnBody("voiceOn"), /if \(!ttsAvailable\) \{ stopSpeech\(\); cachedSpeech = null; \}/, "voiceOn, not stopSpeech, clears the cache when TTS turns off");
});
