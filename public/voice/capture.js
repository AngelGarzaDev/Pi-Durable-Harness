// Voice capture: microphone recording, clip conversion and the VAD poll.
// Extracted verbatim from public/app.js (PLAN Voice Card V0-1; no behaviour change).
// Class D driver (docs/frontend.md): state, elements and cross-module calls are injected
// by app.js through deps; this module imports no app.js/state.js state.
import { encodeWav, vadStep, VAD_POLL_MS } from "../views/voice-view.js";

export function createCapture(deps) {
	const { appState, sendMsg, setVoiceMsg, exitConversation, refreshConvoBtn, clearConvoThinkingGrace, stopSpeech, retirePendingSpeech, convoBtn, MIC_MAX_MS } = deps;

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

async function startListening() {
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
		try {
			stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
		} catch (e) {
			if (!e || e.name !== "OverconstrainedError") throw e;
			stream = await navigator.mediaDevices.getUserMedia({ audio: true });
		}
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
				startListening().then((started) => { if (!started && appState.convoOn) exitConversation(); });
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
			sendMsg({ type: "voice.stt", audio, mime: "audio/wav" });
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
return { startListening };
}
