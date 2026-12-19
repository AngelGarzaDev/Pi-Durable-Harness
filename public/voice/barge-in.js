// Voice barge-in (PLAN Card B1): real speech over playback pauses it at once,
// the mic keeps streaming as a new turn, and the server decision
// (interrupt.confirm/cancel, B2) or the 2s local timeout settles it: confirm
// clears the buffered reply, cancel/timeout resume from the paused point.
// Frozen protocol (D-B1-1/D-B1-2 in NOTES): playback.paused/resumed are
// client->server {turnId,chatId} with the OLD reply turnId (B2 amendment:
// playback.paused also carries the page-local played-sample count at pause
// time for server heard-text). Trigger, timers and player/socket/capture calls are
// injected deps so the state machine unit-tests with fakes.

export function createBargeIn(deps) {
	const { appState, pausePlayback, resumePlayback, clearPlayback, sendPlaybackPaused, sendPlaybackResumed, beginBargeTurn, discardBargeTurn, setMutedCapture, refreshConvoBtn, setVoiceMsg } = deps;
	const setTimeoutFn = deps.setTimeoutFn ?? ((fn, ms) => setTimeout(fn, ms));
	const clearTimeoutFn = deps.clearTimeoutFn ?? ((id) => clearTimeout(id));
	const TIMEOUT_MS = deps.timeoutMs ?? 2000;
	let mode = "idle"; // idle | paused (a barge-in decision is pending)
	let pausedTurnId = null;
	let playedCount = 0; // page-local played samples at pause time (D-B1-2)
	let timer = null;
	let muted = false;
	let muteHold = false; // playback held by mute (local only, no protocol sends)

	function disarm() {
		if (timer !== null) { try { clearTimeoutFn(timer); } catch { /* already fired */ } timer = null; }
	}

	function resumeAfterDecision() {
		const turnId = pausedTurnId;
		mode = "idle";
		pausedTurnId = null;
		playedCount = 0;
		if (muted) {
			muteHold = true; // the decision says resume, but mute wins (D-B1-5, review F2): stay held until unmute, and send no playback.resumed (nothing resumed)
		} else {
			resumePlayback?.();
			if (typeof turnId === "number") sendPlaybackResumed?.(turnId);
		}
		discardBargeTurn?.(); // the tentative barge turn is abandoned locally (mirrors the misfire path)
		refreshConvoBtn?.();
	}

	function onTimeout() {
		timer = null;
		if (mode !== "paused") return;
		resumeAfterDecision(); // no server decision within 2s (B2 not merged / false alarm): resume
	}

	function handleSpeechStart() {
		if (!appState?.convoOn || muted || mode !== "idle") return false;
		const counted = pausePlayback?.();
		if (!counted) return false; // nothing actually playing (e.g. speak-waiting): not a barge-in
		pausedTurnId = typeof counted.turnId === "number" ? counted.turnId : null;
		playedCount = typeof counted.played === "number" ? counted.played : 0;
		mode = "paused";
		if (pausedTurnId !== null) sendPlaybackPaused?.(pausedTurnId, playedCount); // before beginBargeTurn: old turnId must still be fresh server-side; B2: played count rides along for heard-text
		beginBargeTurn?.(); // new turn: mic frames stream while the decision is pending
		disarm();
		timer = setTimeoutFn(onTimeout, TIMEOUT_MS);
		setVoiceMsg?.("Paused playback — talk now.");
		return true;
	}

	function handleInterrupt(msg) {
		if (mode !== "paused" || !msg) return false;
		if (typeof msg.turnId === "number" && pausedTurnId !== null && msg.turnId !== pausedTurnId) return false; // stale decision for another reply
		if (pausedTurnId === null && typeof msg.turnId === "number") return false; // numeric decisions pertain to a streamed turn, never to this seq/element pause (review F6)
		if (msg.type === "interrupt.confirm") {
			disarm();
			mode = "idle";
			pausedTurnId = null;
			playedCount = 0;
			clearPlayback?.(); // buffered reply audio discarded; the barge turn keeps streaming
			refreshConvoBtn?.();
			return true;
		}
		if (msg.type === "interrupt.cancel") {
			disarm();
			resumeAfterDecision();
			return true;
		}
		return false;
	}

	function setMuted(m) {
		muted = !!m;
		setMutedCapture?.(muted);
		if (muted) {
			if (mode === "idle" && !muteHold && pausePlayback?.()) muteHold = true; // hold playback position, local only
		} else if (muteHold) {
			muteHold = false;
			if (mode === "idle") resumePlayback?.(); // never resume over a pending barge-in decision
		}
		return muted;
	}

	function reset() { // conversation exit: pending decision + mute hold die with the conversation
		disarm();
		mode = "idle";
		pausedTurnId = null;
		playedCount = 0;
		muteHold = false;
		if (muted) { muted = false; setMutedCapture?.(false); } // mute must not leak into the next conversation (review F4)
	}

	function getState() {
		return { mode, muted, muteHold, pausedTurnId, playedCount };
	}

	return { handleSpeechStart, handleInterrupt, setMuted, isMuted: () => muted, reset, getState };
}
