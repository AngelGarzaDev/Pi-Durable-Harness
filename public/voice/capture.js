// Voice capture: clip recording (RMS fallback) and the L1 hands-free streaming session.
// Extracted verbatim from public/app.js (PLAN Voice Card V0-1); PLAN Card L1 adds the
// persistent-mic streaming path (Silero detector, pre-roll, 20 ms PCM frames, push-to-talk)
// and keeps the clip path as the assets-failed fallback.
// Class D driver (docs/frontend.md): state, elements and cross-module calls are injected
// by app.js through deps; this module imports no app.js/state.js state.
import { encodeWav, vadStep, VAD_POLL_MS } from "../views/voice-view.js";

// Streaming wire format (frozen in shared/protocol.ts): 20 ms PCM16 LE mono frames at 16 kHz
// ride binary kind-1 frames on /ws/voice; the detector emits 512-sample frames, re-chunked here.
export const STREAM_FRAME_SAMPLES = 320;
const PREROLL_FRAMES = 10; // 320 ms of 512-sample detector frames kept before speech starts

export function floatToPcm16LE(samples) {
	const bytes = new Uint8Array(samples.length * 2);
	const view = new DataView(bytes.buffer);
	for (let i = 0; i < samples.length; i++) {
		const s = Math.max(-1, Math.min(1, samples[i]));
		view.setInt16(i * 2, s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff), true);
	}
	return bytes;
}

export function createCapture(deps) {
	const { appState, sendVoiceStt, setVoiceMsg, exitConversation, refreshConvoBtn, clearConvoThinkingGrace, armConvoThinkingGrace, stopSpeech, retirePendingSpeech, convoBtn, MIC_MAX_MS } = deps;
	const { pttBtn, beginTurn, sendFrame, sendTurnEnd, sendTurnStart } = deps;

function bytesToBase64(bytes) {
	let s = "";
	for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
	return btoa(s);
}

// Browser clip (webm/ogg/mp4) -> 16 kHz mono WAV, the format the speech model takes.
async function clipToWavBase64(blob) {
	const ctx = new AudioContext();
	let decoded;
	try {
		decoded = await ctx.decodeAudioData(await blob.arrayBuffer());
	} finally {
		await ctx.close();
	}
	const off = new OfflineAudioContext(1, Math.ceil(decoded.duration * 16000), 16000);
	const src = off.createBufferSource();
	src.buffer = decoded;
	src.connect(off.destination);
	src.start();
	const rendered = await off.startRendering();
	const wav = await encodeWav(rendered.getChannelData(0), 16000).arrayBuffer();
	return bytesToBase64(new Uint8Array(wav));
}

// Card mic constraints: AEC "all" first, plain AEC on OverconstrainedError, bare audio last.
async function openMicStream() {
	const attempts = [
		{ channelCount: 1, echoCancellation: "all", noiseSuppression: true, autoGainControl: true },
		{ channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
		true,
	];
	let lastErr;
	for (let i = 0; i < attempts.length; i++) {
		try { return await navigator.mediaDevices.getUserMedia({ audio: attempts[i] }); }
		catch (e) {
			lastErr = e;
			if (!e || e.name !== "OverconstrainedError") throw e;
		}
	}
	throw lastErr;
}

async function startClipListening() {
	clearConvoThinkingGrace(); // central clear point: listening supersedes any thinking-strand grace
	appState.pendingAutoText = null; // a recorded thinking reply must never be spoken over a later turn
	const gen = appState.convoGen;
	if (appState.micStop || appState.convoStarting) return false;
	if (appState.sttPending) {
		setVoiceMsg("Still transcribing the previous recording…");
		return false;
	}
	if (!appState.ws || appState.ws.readyState !== WebSocket.OPEN) {
		setVoiceMsg("Not connected. Click Conversation to try again.");
		return false;
	}
	if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
		setVoiceMsg(!window.isSecureContext
			? `Recording needs HTTPS or localhost \u2014 this origin (${window.location.origin}) is not a secure context.`
			: "This browser cannot record audio.");
		return false;
	}
	// Barge-in at entry too: playing or still-being-read speech never refuses listening. Stop any
	// playback and retire the outstanding TTS (its late response is consumed quietly), then listen.
	if ((appState.replyEl && !appState.replyEl.paused) || appState.ttsPending || appState.ttsLate) {
		stopSpeech();
		retirePendingSpeech();
	}
	appState.convoStarting = true;
	let stream;
	try {
		stream = await openMicStream();
	} catch {
		appState.convoStarting = false;
		setVoiceMsg("Microphone access was refused.");
		if (appState.convoOn) exitConversation();
		return false;
	}
	appState.convoStarting = false;
	if (gen !== appState.convoGen) {
		for (const t of stream.getTracks()) t.stop();
		return false;
	}
	appState.convoOn = true;
	appState.convoPhase = "listening";
	// discardNextClip is deliberately not cleared here: a still-pending onstop from an exited
	// recording must be the one to consume it (see rec.onstop).
	const chunks = [];
	const mimeCandidates = ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus", "audio/mp4"];
	const mimeType = typeof MediaRecorder.isTypeSupported === "function" ? mimeCandidates.find((m) => MediaRecorder.isTypeSupported(m)) : undefined;
	const rec = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
	const timer = setTimeout(() => appState.micStop?.(), MIC_MAX_MS);
	convoBtn.classList.add("recording");
	// Hands-free VAD polls the live stream after rec.start(): RMS from an AnalyserNode feeds vadStep, and an
	// endpoint stops through this recording's micStop directly (the send path), so micStop self-nulling is
	// the single exit and a turn can never send twice. VAD cleanup is exactly-once (vadStopped) from both
	// micStop and rec.onstop; ticks from a stale generation/recorder are no-ops.
	let vadState = { speechMs: 0, silenceMs: 0, armed: false };
	let vadCtx = null;
	let vadSource = null;
	let vadAnalyser = null;
	let vadTimer = null;
	let vadStopped = false;
	const stopVad = () => {
		if (vadStopped) return;
		vadStopped = true;
		if (vadTimer !== null) clearInterval(vadTimer);
		vadTimer = null;
		try { vadSource?.disconnect(); } catch { /* best-effort VAD teardown */ }
		try { vadAnalyser?.disconnect(); } catch { /* best-effort VAD teardown */ }
		vadSource = null;
		vadAnalyser = null;
		const ctxToClose = vadCtx;
		vadCtx = null;
		if (ctxToClose) {
			const closing = ctxToClose.close();
			if (closing && typeof closing.catch === "function") closing.catch(() => { /* best-effort VAD teardown */ });
		}
	};
	const stopThisMic = () => {
		clearTimeout(timer);
		stopVad();
		if (appState.micStop === stopThisMic) appState.micStop = null;
		convoBtn.classList.remove("recording");
		refreshConvoBtn();
		if (rec.state !== "inactive") rec.stop();
	};
	appState.micStop = stopThisMic;
	const startVad = () => {
		try {
			vadCtx = new AudioContext();
			vadCtx.resume()?.catch(() => { /* best-effort VAD resume */ });
			vadSource = vadCtx.createMediaStreamSource(stream);
			vadAnalyser = vadCtx.createAnalyser();
			vadAnalyser.fftSize = 1024;
			if (typeof vadAnalyser.getFloatTimeDomainData !== "function") throw new Error("getFloatTimeDomainData unavailable");
			vadSource.connect(vadAnalyser);
		} catch {
			stopVad(); // VAD is best-effort: manual Stop and the 60s cap still end the recording
			return;
		}
		const samples = new Float32Array(vadAnalyser.fftSize);
		vadTimer = setInterval(() => {
			if (vadStopped || gen !== appState.convoGen || appState.micStop !== stopThisMic || rec.state === "inactive") return;
			if (!vadCtx || vadCtx.state !== "running") return; // a suspended context reports silence: never count it toward an endpoint
			vadAnalyser.getFloatTimeDomainData(samples);
			let sum = 0;
			for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
			const rms = Math.sqrt(sum / samples.length);
			const step = vadStep(vadState, rms, VAD_POLL_MS);
			vadState = step.state;
			if (step.endpoint) appState.micStop();
		}, VAD_POLL_MS);
	};
	rec.ondataavailable = (e) => chunks.push(e.data);
	rec.onstop = async () => {
		stopVad();
		for (const t of stream.getTracks()) t.stop();
		if (appState.discardNextClip) { appState.discardNextClip = false; return; }
		const blob = new Blob(chunks, { type: rec.mimeType || "audio/webm" });
		if (blob.size === 0) {
			setVoiceMsg("Nothing was recorded.");
			if (appState.convoOn) {
				appState.convoPhase = "listening";
				refreshConvoBtn();
				startClipListening().then((started) => { if (!started && appState.convoOn) exitConversation(); });
			}
			return;
		}
		appState.sttPending = true;
		if (appState.convoOn) appState.convoPhase = "transcribing";
		refreshConvoBtn();
		setVoiceMsg("Transcribing…");
		try {
			let audio;
			try {
				audio = await clipToWavBase64(blob);
			} catch {
				audio = await clipToWavBase64(blob); // retry once with a fresh AudioContext (clipToWavBase64 creates one per call)
			}
			if (gen !== appState.convoGen) { appState.sttPending = false; return; }
			sendVoiceStt(audio, "audio/wav");
		} catch {
			appState.sttPending = false;
			setVoiceMsg("This recording could not be decoded in this browser.");
			if (appState.convoOn) exitConversation();
		}
	};
	rec.start();
	startVad();
	refreshConvoBtn();
	setVoiceMsg("Listening… pause to send, or click Stop to end the conversation and discard this recording.");
	return true;
}
// --- Hands-free streaming session (PLAN Card L1) ---
// The mic opens once per conversation and stays open while the agent speaks. The detector
// (Silero via vendored vad-web by default; deps.createDetector in tests) emits 512-sample
// frames plus speech start/end/misfire events. Speech start begins a turn (turn.start via
// beginTurn) and flushes the 320 ms pre-roll ring as 20 ms PCM16 binary frames; 200 ms of
// quiet (onSpeechEnd via redemptionMs) sends turn.end reason "silence" and waits — resumed
// speech re-sends turn.start on the SAME turn id. Detector events are gated while a reply is
// playing or the phase is thinking/transcribing, so the agent's own voice never starts a turn.
// Push-to-talk mode (localStorage pdw.ptt): detector ignored, frames flow only while held.
let streamSession = null;
let streamFailed = false;

function pttModeRead() {
	try { return globalThis.localStorage?.getItem("pdw.ptt") === "1"; } catch { return false; }
}
let pttModeOn = pttModeRead();
let muted = false; // B1 mute (app.js Mute button): frames dropped, speech-start ignored
function refreshPttBtn() { pttBtn?.setAttribute("aria-pressed", String(pttModeOn)); }

async function defaultCreateDetector(handlers, stream) {
	const MicVAD = globalThis.vad?.MicVAD;
	if (typeof MicVAD !== "function") throw new Error("vad assets unavailable");
	const vad = await MicVAD.new({
		model: "v5",
		baseAssetPath: "/vendor/vad/",
		onnxWASMBasePath: "/vendor/vad/",
		positiveSpeechThreshold: 0.65,
		negativeSpeechThreshold: 0.35,
		minSpeechMs: 256,
		preSpeechPadMs: 320,
		redemptionMs: 200,
		getStream: async () => stream,
		startOnLoad: false,
		onFrameProcessed: (probs, frame) => handlers.onFrame(frame, probs),
		onSpeechStart: () => handlers.onSpeechStart(),
		onSpeechRealStart: () => handlers.onSpeechRealStart?.(),
		onSpeechEnd: () => handlers.onSpeechEnd(),
		onVADMisfire: () => handlers.onVADMisfire(),
	});
	await vad.start();
	return { destroy: () => { try { vad.destroy?.(); } catch { /* best-effort VAD teardown */ } } };
}

function appendSamples(s, samples) {
	for (let i = 0; i < samples.length; i++) s.queue.push(samples[i]);
	while (s.turnId && s.queue.length >= STREAM_FRAME_SAMPLES) {
		const chunk = s.queue.splice(0, STREAM_FRAME_SAMPLES);
		sendFrame(1, s.turnId, floatToPcm16LE(chunk));
	}
}
function flushPreRoll(s) { const ring = s.ring; s.ring = []; for (const f of ring) appendSamples(s, f); }

function sessionOnFrame(frame, probs) {
	const s = streamSession;
	if (!s?.alive) return;
	if (muted) return; // B1 mute: drop frames entirely (not even ring-buffered)
	const copy = frame.slice(); // the worklet buffer is reused by the detector
	// The ring holds only frames not yet sent, so a pre-roll flush can never re-send
	// audio that already went out live during hearing.
	if (s.pttHeld || (appState.convoPhase === "hearing" && s.turnId)) appendSamples(s, copy);
	else { s.ring.push(copy); if (s.ring.length > PREROLL_FRAMES) s.ring.shift(); }
	// SpeechStart fires once per segment: if it was gated (playback/thinking) when it fired,
	// a still-speaking frame after the gate lifts re-triggers the start path (gates rechecked there).
	if (probs?.isSpeech === true && appState.convoPhase === "listening") sessionOnSpeechStart();
}
function replyPlaying() {
	return (appState.replyEl && !appState.replyEl.paused) || appState.ttsPending;
}
function sessionOnSpeechStart(isRealStart) {
	const s = streamSession;
	if (!s?.alive || s.pttHeld || pttModeOn || !appState.convoOn || muted) return; // PTT mode: the detector never starts a turn; B1 mute drops speech too
	const phase = appState.convoPhase;
	if (isRealStart && (phase === "speaking" || phase === "speak-waiting") && replyPlaying()) { deps.onBargeInSpeech?.(); return; } // B1: CONFIRMED-real speech over playback pauses it; provisional starts must not pre-empt (review F3)
	if (phase === "speaking" || phase === "speak-waiting" || phase === "thinking" || phase === "transcribing") return;
	if (replyPlaying()) return;
	if (phase === "listening") {
		s.turnId = beginTurn();
		appState.convoPhase = "hearing";
		flushPreRoll(s);
		refreshConvoBtn();
	} else if (phase === "waiting") {
		sendTurnStart(); // resume: same turn id, turn.start re-sent
		appState.convoPhase = "hearing";
		flushPreRoll(s);
		refreshConvoBtn();
	}
}
function sessionOnSpeechRealStart() {
	// Vendored VAD's confirmed-real speech start (>= minSpeechMs). Only this signal
	// may pre-empt playback: the provisional onSpeechStart also fires for short blips
	// that end in onVADMisfire, and pausing on those would strand playback paused
	// until the barge-in decision timeout (review F3). All other phases keep the
	// existing provisional routing inside sessionOnSpeechStart.
	sessionOnSpeechStart(true);
}
function startBargeTurn() {
	const s = streamSession;
	if (!s?.alive || muted || s.turnId !== null) return false;
	if (appState.convoPhase !== "speaking" && appState.convoPhase !== "speak-waiting") return false;
	s.turnId = beginTurn();
	appState.convoPhase = "hearing";
	flushPreRoll(s);
	refreshConvoBtn();
	return true;
}
function discardBargeTurn() {
	const s = streamSession;
	if (!s?.alive || s.turnId === null || (appState.convoPhase !== "hearing" && appState.convoPhase !== "waiting")) return false; // waiting: the barge utterance already ended (silence) inside the decision window, turnId retained (review F1)
	s.discardTurnIds.add(s.turnId); // its later turn.closed must not force thinking (mirrors the misfire path)
	s.turnId = null;
	s.queue.length = 0;
	s.ring.length = 0;
	appState.convoPhase = "speaking";
	refreshConvoBtn();
	return true;
}
function setMuted(m) {
	muted = !!m;
		if (muted && streamSession) { streamSession.ring.length = 0; streamSession.queue.length = 0; }
	return muted;
}
function sessionOnSpeechEnd() {
	const s = streamSession;
	if (!s?.alive || s.pttHeld) return;
	if (appState.convoPhase === "hearing" && s.turnId) {
		sendTurnEnd("silence");
		s.queue.length = 0;
		appState.convoPhase = "waiting";
		refreshConvoBtn();
	}
}
function sessionOnVADMisfire() {
	const s = streamSession;
	if (!s?.alive || s.pttHeld) return;
	if (appState.convoPhase === "hearing" && s.turnId) {
		sendTurnEnd("silence");
		s.discardTurnIds.add(s.turnId); // its later turn.closed must not force the thinking phase
		s.turnId = null;
		s.queue.length = 0;
		s.ring.length = 0;
		appState.convoPhase = "listening";
		refreshConvoBtn();
	}
}
function handleTurnClosed(msg) {
	const s = streamSession;
	if (!s?.alive) return;
	if (msg && typeof msg.turnId === "number" && s.discardTurnIds.has(msg.turnId)) {
		s.discardTurnIds.delete(msg.turnId);
		if (s.turnId === msg.turnId) s.turnId = null;
		return; // a misfire's close: stay listening, never force thinking
	}
	if (msg && typeof msg.turnId === "number" && s.turnId !== null && msg.turnId !== s.turnId) return;
	s.turnId = null;
	s.pttHeld = false;
	s.queue.length = 0;
	const phase = appState.convoPhase;
	if (appState.convoOn && (phase === "hearing" || phase === "waiting" || phase === "listening")) {
		appState.convoPhase = "thinking";
		refreshConvoBtn();
		armConvoThinkingGrace?.(); // strand recovery if no reply is ever spoken for this turn
	}
}
function pttPress() {
	if (!pttModeOn || muted) return false; // B1 mute wins over PTT (D-B1-5, review F4)
	const s = streamSession;
	if (!s?.alive || !appState.convoOn || s.pttHeld) return false;
	const phase = appState.convoPhase;
	if (phase === "speaking" || phase === "speak-waiting" || phase === "thinking" || phase === "transcribing") return false;
	if (phase === "listening") { s.turnId = beginTurn(); flushPreRoll(s); }
	else if (phase === "waiting") { sendTurnStart(); flushPreRoll(s); }
	else if (phase !== "hearing") return false;
	s.pttHeld = true;
	appState.convoPhase = "hearing";
	refreshConvoBtn();
	return true;
}
function pttRelease() {
	const s = streamSession;
	if (!s?.alive || !s.pttHeld) return false;
	s.pttHeld = false;
	if (s.turnId && appState.convoPhase === "hearing") {
		sendTurnEnd("manual");
		s.turnId = null;
		s.queue.length = 0;
		appState.convoPhase = "listening";
		refreshConvoBtn();
	}
	return true;
}
function togglePttMode() {
	pttModeOn = !pttModeOn;
	try { globalThis.localStorage?.setItem("pdw.ptt", pttModeOn ? "1" : "0"); } catch { /* storage unavailable: mode lasts this page */ }
	refreshPttBtn();
	setVoiceMsg(pttModeOn ? "Push-to-talk on: hold Space or the Push-to-talk button to talk." : "Hands-free on: just talk while Conversation is listening.");
}
function isTypingTarget(t) {
	const tag = t?.tagName;
	return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || t?.isContentEditable === true;
}
let pttHeldTurn = false;
if (pttBtn) {
	pttBtn.addEventListener("pointerdown", (e) => { if (pttPress()) { pttHeldTurn = true; try { pttBtn.setPointerCapture?.(e?.pointerId); } catch { /* capture is best-effort */ } } });
	const releaseBtn = () => { if (pttRelease()) { pttHeldTurn = true; setTimeout(() => { pttHeldTurn = false; }, 0); } };
	pttBtn.addEventListener("pointerup", releaseBtn);
	pttBtn.addEventListener("pointercancel", releaseBtn);
	pttBtn.addEventListener("click", () => { if (pttHeldTurn) { pttHeldTurn = false; return; } togglePttMode(); });
	refreshPttBtn();
}
if (typeof document !== "undefined") {
	document.addEventListener("keydown", (e) => { if (e.code !== "Space" || e.repeat || isTypingTarget(e.target)) return; if (pttPress()) e.preventDefault?.(); });
	document.addEventListener("keyup", (e) => { if (e.code !== "Space") return; if (pttRelease()) e.preventDefault?.(); }); // release is unconditional (no typing guard): a guarded keyup could stick the hold
	document.addEventListener("visibilitychange", () => { if (document.hidden) pttRelease(); });
}
if (typeof globalThis.addEventListener === "function") {
	globalThis.addEventListener("blur", () => { pttRelease(); }); // a lost keyup (alt-tab) must not stick PTT held
}
function stopStreamSession() {
	const s = streamSession;
	if (!s?.alive) return;
	s.alive = false;
	s.pttHeld = false;
	streamSession = null;
	appState.discardNextClip = false; // exitConversation sets it for any micStop; this session has no clip to discard
	try { s.detector?.destroy?.(); } catch { /* best-effort VAD teardown */ }
	for (const t of s.stream.getTracks()) t.stop();
	if (appState.micStop === stopStreamSession) appState.micStop = null;
	convoBtn.classList.remove("recording");
	refreshConvoBtn();
}
async function startStreamSession() {
	clearConvoThinkingGrace();
	appState.pendingAutoText = null;
	const gen = appState.convoGen;
	if (appState.micStop || appState.convoStarting) return false;
	if (appState.sttPending) { setVoiceMsg("Still transcribing the previous recording\u2026"); return false; }
	if (!appState.ws || appState.ws.readyState !== (globalThis.WebSocket?.OPEN ?? 1)) {
		setVoiceMsg("Not connected. Click Conversation to try again.");
		return false;
	}
	if (!navigator.mediaDevices?.getUserMedia) {
		setVoiceMsg(!window.isSecureContext
			? "Recording needs HTTPS or localhost \u2014 this origin (" + window.location.origin + ") is not a secure context."
			: "This browser cannot record audio.");
		return false;
	}
	if (replyPlaying() || appState.ttsLate) { stopSpeech(); retirePendingSpeech(); }
	appState.convoStarting = true;
	let stream;
	try { stream = await openMicStream(); } catch {
		appState.convoStarting = false;
		setVoiceMsg("Microphone access was refused.");
		if (appState.convoOn) exitConversation();
		return false;
	}
	appState.convoStarting = false;
	if (gen !== appState.convoGen) { for (const t of stream.getTracks()) t.stop(); return false; }
	const session = { alive: true, stream, detector: null, turnId: null, discardTurnIds: new Set(), pttHeld: false, ring: [], queue: [] };
	const handlers = { onFrame: sessionOnFrame, onSpeechStart: sessionOnSpeechStart, onSpeechRealStart: sessionOnSpeechRealStart, onSpeechEnd: sessionOnSpeechEnd, onVADMisfire: sessionOnVADMisfire };
	streamSession = session; // live before the detector starts, so its first frames ring-fill
	let detector;
	try { detector = deps.createDetector ? await deps.createDetector(handlers, stream) : await defaultCreateDetector(handlers, stream); }
	catch { if (streamSession === session) streamSession = null; session.alive = false; for (const t of stream.getTracks()) t.stop(); return gen === appState.convoGen ? "fallback" : false; } // an exit during load must not resurrect via the clip path
	if (gen !== appState.convoGen) {
		if (streamSession === session) streamSession = null;
		session.alive = false;
		try { detector?.destroy?.(); } catch { /* best-effort VAD teardown */ }
		for (const t of stream.getTracks()) t.stop();
		return false;
	}
	session.detector = detector;
	appState.convoOn = true;
	appState.convoPhase = "listening";
	appState.micStop = stopStreamSession;
	convoBtn.classList.add("recording");
	refreshConvoBtn();
	setVoiceMsg(pttModeOn ? "Push-to-talk: hold Space or the button and talk." : "Listening\u2026 just talk.");
	return true;
}
async function startListening() {
	if (streamSession?.alive) {
		if (!appState.convoOn) appState.convoOn = true;
		if (appState.convoPhase === "off") appState.convoPhase = "listening";
		refreshConvoBtn();
		return true;
	}
	const canStream = typeof beginTurn === "function" && typeof sendFrame === "function" && typeof sendTurnEnd === "function" && typeof sendTurnStart === "function";
	if (!canStream || streamFailed) return startClipListening();
	const started = await startStreamSession();
	if (started === true) return true;
	if (started === "fallback") { streamFailed = true; return startClipListening(); }
	return false;
}
return { startListening, handleTurnClosed, pttPress, pttRelease, startBargeTurn, discardBargeTurn, setMuted };
}
