// Voice conversation: phase loop (listen/think/speak), thinking-grace recovery and auto-read.
// Extracted verbatim from public/app.js (PLAN Voice Card V0-1; no behaviour change).
// Class D driver (docs/frontend.md): state, elements and cross-module calls are injected
// by app.js through deps; this module imports no app.js/state.js state.
import { autoReadStep } from "../views/voice-view.js";

export function createConversation(deps) {
	const { appState, audioMsg, convoBtn, items, CONVO_ADVANCE_DELAY_MS, CONVO_THINKING_GRACE_MS, speakText, stopSpeech, invalidateSpeechSequence, retirePendingSpeech, startListening, onBargeInReset, onConversationExit } = deps;
 // echo tail: wait this long after playback ends before re-listening
 // thinking-strand recovery grace (re-armed while busy; no absolute thinking timeout)
 // an STT wait (transcribing) — TTS waits use ttsPending below, never this flag
// Read-aloud watchdog: the server timeout is DEFAULT_TIMEOUT_MS (360s) in src/voice.ts, so this
// client wait must stay above it (SPEAK_TIMEOUT_MS must stay above DEFAULT_TIMEOUT_MS).
 // one voice-tts per chunk, each well under the server 4000-char cap
 // emotion snapshot taken when pendingText was sent, so a late single chunk is cached under its own tag
 // the watchdog fired but audio (or an error) for pendingText may still arrive
 // ttsGen snapshot of a retired outstanding voice-tts (see retirePendingSpeech), else null
 // an auto-read reply stashed while retired/pending speech is outstanding
 // off | listening | hearing | waiting | transcribing | thinking | speak-waiting | speaking
 // hearing/waiting are the L1 streaming phases (capture.js): speech in progress / 200ms quiet, turn still open
 // bumped on every exit/barge-in: continuations captured with an older gen are dead
 // a getUserMedia call inside startListening is in flight
 // the next rec.onstop belongs to a recording Conversation was exited during
 // pending echo-tail delay before advanceConversation re-listens; cancelled on exit
 // thinking-phase reply text recorded for grace recovery when autoReadStep does not speak it
 // thinking-strand grace timer (gen-guarded; re-armed while the agent stays busy)
 // playSeq generation already settled (advanced or exited) exactly once
 // { text, bytes: Uint8Array[] } of a complete played sequence (one entry per chunk), kept for instant replay
 // speechCacheKey(cachedSpeech.text, its emotion tag); a replay must match on both text and tag
 // one element for all replies; unlocked by a click, then given each reply's src in playWav
function consumeRetiredSpeech() {
	// Consume a retired outstanding response (late voice-audio or error): clear the retired/late
	// state and replay a deferred auto-read (deferredAutoText) when Conversation is still thinking.
	appState.retiredTtsGen = null;
	appState.ttsLate = false;
	appState.pendingText = null;
	appState.pendingSpeechTag = "";
	appState.deadSpeechChunks = null;
	const deferred = appState.deferredAutoText;
	appState.deferredAutoText = null;
	if (deferred && appState.convoOn && appState.convoPhase === "thinking") {
		clearConvoThinkingGrace(); // leaving thinking: the grace recovery must not also fire for this reply
		appState.pendingAutoText = null;
		appState.convoPhase = "speak-waiting";
		refreshConvoBtn();
		const started = speakText(deferred, true);
		if (!started) exitConversation("Conversation stopped: the reply could not be read aloud.");
	}
}

function voiceOn(ttsAvailable, sttAvailable) {
	document.documentElement.classList.toggle("voice-on", ttsAvailable === true || sttAvailable === true);
	document.documentElement.classList.toggle("tts-on", ttsAvailable === true);
	document.documentElement.classList.toggle("stt-on", sttAvailable === true);
	convoBtn.hidden = !(ttsAvailable === true && sttAvailable === true);
	if (!(ttsAvailable === true && sttAvailable === true)) exitConversation(appState.convoOn ? "Conversation needs both voice servers." : undefined);
	if (!ttsAvailable) { stopSpeech(); appState.cachedSpeech = null; } // TTS off ends speech and drops the replay cache
}

function setVoiceMsg(text) {
	deps.debug?.record("voice-msg", { msg: typeof text === "string" ? text : "", phase: appState.convoPhase }); // VF3: single funnel for voice status lines (sanitized + capped in the debug module)
	audioMsg.textContent = text;
}

// The newest reply is the last transcript item when it is assistant text (not a tool step).
function maybeReadAloud(entries) {
	const all = entries.flatMap((e) => items(e));
	const last = all[all.length - 1];
	const text = last && last.cls === "assistant" ? last.text : null;
	const step = autoReadStep(appState.autoRead, text);
	appState.autoRead = step.state;
	// Thinking-strand recovery: record the reply text for the grace timer whenever Conversation is
	// thinking, REGARDLESS of step.speak. autoReadStep consumes the baseline before the phase gate
	// above it, so identical replies, the first reply in a chat (baseline reset on open) and
	// tool-ending replies (text null) would otherwise strand phase="thinking" forever. A null text
	// (the run ended in a tool item) clears any earlier recorded text: there is nothing to speak.
	if (text && appState.convoOn && appState.convoPhase === "thinking") appState.pendingAutoText = text;
	else if (appState.convoOn && appState.convoPhase === "thinking") appState.pendingAutoText = null;
	// Only a reply to a conversation turn (phase "thinking") is spoken: a reply to an earlier message
	// finishing while we are listening must never play over the live microphone.
	if (step.speak && appState.convoOn && appState.convoPhase === "thinking" && document.documentElement.classList.contains("tts-on")) {
		clearConvoThinkingGrace(); // leaving thinking for speak-waiting: the grace must not fire for this reply
		appState.pendingAutoText = null; // the normal path speaks this text now (the speak-waiting transition is the guard against double-speak)
		appState.convoPhase = "speak-waiting";
		refreshConvoBtn();
		const started = speakText(text, true);
		if (!started) {
			if ((appState.ttsPending || appState.retiredTtsGen !== null) && appState.convoOn) {
				// The refusal is solely pending/retired speech: do not exit. Retire any still-pending
				// request first (a no-op when nothing is outstanding, idempotent when already retired)
				// so its eventual audio/error reaches consumeRetiredSpeech via the retired branches —
				// a merely pending request resolved below would play and never consume the stash.
				// Then stash this reply and stay in thinking for the replay there.
				retirePendingSpeech();
				appState.deferredAutoText = text;
				appState.convoPhase = "thinking";
				refreshConvoBtn();
			} else {
				exitConversation("Conversation stopped: the reply could not be read aloud.");
			}
		}
	}
}

function refreshConvoBtn() {
	convoBtn.setAttribute("aria-pressed", String(appState.convoOn));
	if (!appState.convoOn) {
		convoBtn.textContent = "Conversation";
		convoBtn.title = "Voice conversation: talk, and replies are spoken aloud. Needs both voice servers.";
	} else if (appState.micStop) {
		convoBtn.textContent = "Stop";
		convoBtn.title = "Stop conversation";
	} else if (appState.convoPhase === "speaking") {
		convoBtn.textContent = "Conversation";
		convoBtn.title = "Click to interrupt and talk";
	} else {
		convoBtn.textContent = "Conversation";
		convoBtn.title = "Click to end conversation";
	}
}

function exitConversation(msg) {
	const wasOn = appState.convoOn;
	const phase = appState.convoPhase;
	appState.convoGen++;
	if (onBargeInReset) { try { onBargeInReset(); } catch { /* barge-in reset is best-effort */ } }
	if (appState.convoAdvanceTimer !== null) clearTimeout(appState.convoAdvanceTimer);
	appState.convoAdvanceTimer = null;
	clearConvoThinkingGrace();
	appState.pendingAutoText = null;
	appState.pendingBlockedPlay = null;
	appState.convoOn = false;
	appState.convoPhase = "off";
	appState.deferredAutoText = null;
	invalidateSpeechSequence(); // an exit (toggle, chat switch, socket close, failure) ends the chunk sequence
	convoBtn.setAttribute("aria-pressed", "false");
	if (wasOn) retirePendingSpeech(); // speaking still being prepared is retired as late/cached, never played
	if (wasOn) { try { onConversationExit?.(); } catch { /* hold release is best-effort */ } }
	if (wasOn && appState.micStop) {
		appState.discardNextClip = true;
		appState.micStop();
	}
	if (wasOn && phase === "speaking") stopSpeech();
	refreshConvoBtn();
	if (msg !== undefined) setVoiceMsg(msg);
}

function settleConversation() {
	if (appState.convoSettledSeq === appState.playSeq) return false;
	appState.convoSettledSeq = appState.playSeq;
	return true;
}

function clearConvoThinkingGrace() {
	if (appState.convoThinkingGraceTimer !== null) clearTimeout(appState.convoThinkingGraceTimer);
	appState.convoThinkingGraceTimer = null;
}

function armConvoThinkingGrace() {
	// Arm the thinking-strand recovery grace, superseding any existing grace timer. Armed on entering
	// thinking and on the busy->idle edge. At fire time: leave quietly if Conversation ended or the
	// phase moved on; if the agent is still busy, re-arm another grace interval (long tool runs
	// legitimately stay busy — there is NO absolute thinking timeout, and partial text is never spoken
	// nor is listening reopened mid-run); if idle and a deferred retired-response replay owns the
	// reply, keep waiting for consumeRetiredSpeech; if idle with recorded text, speak it through the
	// normal speakText entry (pending/retired refusals take the existing deferredAutoText stash);
	// if idle with nothing to speak, re-listen via advanceConversation's delayed path.
	clearConvoThinkingGrace();
	if (!appState.convoOn || appState.convoPhase !== "thinking") return;
	const gen = appState.convoGen;
	appState.convoThinkingGraceTimer = setTimeout(() => {
		appState.convoThinkingGraceTimer = null;
		if (gen !== appState.convoGen) return;
		if (!appState.convoOn || appState.convoPhase !== "thinking") { appState.pendingAutoText = null; return; }
		if (document.body.classList.contains("busy")) { armConvoThinkingGrace(); return; }
		if (appState.deferredAutoText) { armConvoThinkingGrace(); return; }
		const pending = appState.pendingAutoText;
		appState.pendingAutoText = null;
		if (!pending) {
			setVoiceMsg("No spoken reply this time — listening again.");
			advanceConversation();
			return;
		}
		appState.convoPhase = "speak-waiting";
		refreshConvoBtn();
		const started = speakText(pending, true);
		if (!started) {
			if ((appState.ttsPending || appState.retiredTtsGen !== null) && appState.convoOn) {
				retirePendingSpeech();
				appState.deferredAutoText = pending;
				appState.convoPhase = "thinking";
				refreshConvoBtn();
			} else {
				exitConversation("Conversation stopped: the reply could not be read aloud.");
			}
		}
	}, CONVO_THINKING_GRACE_MS);
}

function advanceConversation() {
	// The thinking phase is admitted only for the grace timer's nothing-to-speak recovery: it has no
	// playback generation to settle (playSeq unchanged since the last turn already settled), so the
	// settle exactly-once guard below is skipped for that entry alone; speaking entries still settle.
	if (!appState.convoOn || (appState.convoPhase !== "speaking" && appState.convoPhase !== "speak-waiting" && appState.convoPhase !== "thinking")) return;
	if (appState.convoPhase !== "thinking" && !settleConversation()) return;
	appState.convoPhase = "listening";
	refreshConvoBtn();
	// Echo tail: delay the re-listen so the reply's tail in the room is not picked up as the next
	// turn. Gen-checked (an exit/barge-in supersedes it) and cancelled in exitConversation; a new
	// schedule supersedes any pending one. Barge-in does not come through here and stays immediate.
	const gen = appState.convoGen;
	if (appState.convoAdvanceTimer !== null) clearTimeout(appState.convoAdvanceTimer);
	appState.convoAdvanceTimer = setTimeout(() => {
		appState.convoAdvanceTimer = null;
		if (gen !== appState.convoGen || !appState.convoOn) return;
		startListening().then((started) => { if (!started && appState.convoOn) exitConversation(); });
	}, CONVO_ADVANCE_DELAY_MS);
}
return { voiceOn, setVoiceMsg, consumeRetiredSpeech, maybeReadAloud, refreshConvoBtn, exitConversation, settleConversation, clearConvoThinkingGrace, armConvoThinkingGrace, advanceConversation };
}
