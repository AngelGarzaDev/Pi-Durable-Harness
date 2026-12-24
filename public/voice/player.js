// Voice playback: chunked TTS player, replay cache and gesture-resume unlock.
// Extracted verbatim from public/app.js (PLAN Voice Card V0-1; no behaviour change).
// Class D driver (docs/frontend.md): state, elements and cross-module calls are injected
// by app.js through deps; this module imports no app.js/state.js state.
import { cleanForSpeech, splitSpeechChunks, applyEmotionTag, speechCacheKey, speechVoiceKey, speechEmotionTag, encodeWav } from "../views/voice-view.js";
import { createWorkletSink } from "./player-worklet.js";

// Decode a PCM16 WAV (mono or multi-channel, any sample rate) to mono Int16Array
// at 24 kHz (linear resampling when the source rate differs). Throws on anything
// that is not a well-formed PCM16 WAV so callers keep the cannot-play path.
export function wavToPcm16(bytes) {
	if (!(bytes instanceof Uint8Array)) bytes = new Uint8Array(bytes);
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const tag = (o) => String.fromCharCode(bytes[o], bytes[o + 1], bytes[o + 2], bytes[o + 3]);
	if (bytes.length < 44 || tag(0) !== "RIFF" || tag(8) !== "WAVE") throw new Error("not a WAV");
	let fmt = null;
	let data = null;
	for (let o = 12; o + 8 <= bytes.length && (!fmt || !data);) {
		const id = tag(o);
		const size = view.getUint32(o + 4, true);
		const start = o + 8;
		if (id === "fmt " && size >= 16) {
			fmt = { format: view.getUint16(start, true), channels: view.getUint16(start + 2, true), rate: view.getUint32(start + 4, true), bits: view.getUint16(start + 14, true), chunkSize: size, start };
		} else if (id === "data") {
			data = { start, size: Math.min(size, bytes.length - start) };
		}
		if (start + size <= o) break;
		o = start + size + (size % 2);
	}
	if (!fmt || !data || !fmt.channels || !fmt.rate) throw new Error("unsupported WAV");
	let format = fmt.format;
	let bits = fmt.bits;
	if (format === 65534) { // WAVE_FORMAT_EXTENSIBLE: the SubFormat tag carries the effective format
		if (fmt.chunkSize < 40) throw new Error("unsupported WAV");
		format = view.getUint16(fmt.start + 24, true);
		bits = view.getUint16(fmt.start + 18, true) || bits;
	}
	const bytesPerSample = bits === 16 ? 2 : bits === 24 ? 3 : bits === 32 ? 4 : 0;
	if (!(format === 1 && bytesPerSample) && !(format === 3 && bits === 32)) throw new Error("unsupported WAV");
	const frameBytes = bytesPerSample * fmt.channels;
	const frames = Math.floor(data.size / frameBytes);
	const readSample = (pos) => {
		if (format === 3) return Math.max(-1, Math.min(1, view.getFloat32(pos, true))) * 32767;
		if (bits === 16) return view.getInt16(pos, true);
		if (bits === 24) {
			let v = view.getUint8(pos) | (view.getUint8(pos + 1) << 8) | (view.getUint8(pos + 2) << 16);
			if (v >= 0x800000) v -= 0x1000000;
			return v / 256;
		}
		return Math.max(-32768, Math.min(32767, view.getInt32(pos, true) / 65536));
	};
	const mono = new Float32Array(frames);
	for (let i = 0; i < frames; i++) {
		let sum = 0;
		for (let c = 0; c < fmt.channels; c++) sum += readSample(data.start + i * frameBytes + c * bytesPerSample);
		mono[i] = sum / fmt.channels;
	}
	const clamp16 = (v) => Math.max(-32768, Math.min(32767, Math.round(v)));
	if (fmt.rate === 24000) {
		const out = new Int16Array(frames);
		for (let i = 0; i < frames; i++) out[i] = clamp16(mono[i]);
		return out;
	}
	const n = Math.max(0, Math.round(frames * 24000 / fmt.rate));
	const out = new Int16Array(n);
	for (let i = 0; i < n; i++) {
		const pos = i * fmt.rate / 24000;
		const j = Math.floor(pos);
		const a = frames ? mono[Math.min(j, frames - 1)] : 0;
		const b = frames ? mono[Math.min(j + 1, frames - 1)] : 0;
		out[i] = clamp16(a + (b - a) * (pos - j));
	}
	return out;
}

export function createPlayer(deps) {
	const { appState, sendVoiceTts, markFirstSoundPlayed, setVoiceMsg, advanceConversation, settleConversation, exitConversation, refreshConvoBtn, SPEAK_TIMEOUT_MS, SPEECH_CHUNK_CHARS, SPEECH_CACHE_MAX_CHUNKS, SPEECH_CACHE_MAX_BYTES } = deps;
const makeWorkletSink = deps.makeWorkletSink ?? createWorkletSink;
// Worklet sink lifecycle: "pending" until init settles, then "worklet" (default)
// or "element" when init fails (playBytes fallback for the player lifetime).
let sink = null;
let sinkPromise = null;
let sinkFailed = false;
let sinkMode = "pending";
// The one playback the sink played reports currently belong to:
// {kind:"seq", state} for a speakText sequence, {kind:"stream", turnId} for streamed reply PCM.
let activeCtx = null;
// Streamed reply turns, page-local: turnId -> {turnId, pushed, played, ended, textPlayedSent, live, pending}
const streamTurns = new Map();
let debugSeqCounter = 0; // VF3: speakText sequences have no turnId; this keys their reply capture
// Chunked player state: at most one outstanding voice-tts at a time (voice-socket replies carry turn+chat ids, so
// chunk attribution is by send order), one playSeq per sequence, and depth-1 prefetch (one chunk playing,
// one in flight or buffered ahead). speechSeqState is the active sequence or null; speechSeqGen bumps on
// every invalidation. deadSpeechChunks remembers an invalidated sequence's chunk count while its in-flight
// chunk may still arrive, so retired/late/discard handling can cache a single chunk yet never a partial multi.
 // conversation chunk retained after a NotAllowedError block, replayed on the next gesture
 // the capture-phase gesture-resume listeners are registered exactly once
function finishVoiceWait(gen) {
	// TTS wait only: clears the watchdog timer and ttsPending. It must never touch sttPending, so a
	// retired/abandoned TTS response can never clear a new turn's STT wait.
	if (gen !== undefined && gen !== appState.ttsGen) return;
	if (appState.ttsTimer) clearTimeout(appState.ttsTimer);
	appState.ttsTimer = null;
	appState.ttsPending = false;
}

function invalidateSpeechSequence() {
	// Bump the sequence generation and drop the active sequence and its buffered chunks, so no further
	// chunk is sent and no buffered chunk plays afterward. The chunk count is kept in deadSpeechChunks
	// for the retired/late/discard handling of a chunk that may still be in flight.
	appState.speechSeqGen++;
	appState.pendingBlockedPlay = null; // superseding/invalidating ends any gesture-resume retention for the old sequence
	if (!appState.speechSeqState) return;
	// While a retired outstanding chunk is still awaited, its snapshot count must survive: an unrelated
	// invalidation (e.g. a cache replay) must not overwrite it, or a partial multi-chunk chunk could be
	// cached under the retired text (replay is then blocked by the bytes/chunks length guard, wasting the slot).
	if (appState.retiredTtsGen === null) appState.deadSpeechChunks = appState.speechSeqState.chunks.length;
	appState.speechSeqState.dead = true;
	if (appState.speechSeqState.debugKey) deps.debug?.finaliseReplyTurn(appState.speechSeqState.debugKey, "ended"); // VF3 M1: every sequence end (complete/supersede/stop) passes through invalidation
	appState.speechSeqState.samples = [];
	appState.speechSeqState = null;
}

function isValidSpeechSequence(state) {
	return !!state && !state.dead && state === appState.speechSeqState && state.gen === appState.speechSeqGen;
}

function retirePendingSpeech() {
	// Retire the outstanding voice-tts (if any): clear the watchdog timer, mark it late and keep
	// pendingText so its eventual voice-audio/error can be consumed (and the audio cached) under
	// that text. The send generation is snapshotted so consumption is unambiguous. An already-late
	// (watchdog-fired) outstanding request is retired the same way, so its late arrival is consumed
	// quietly instead of ending a conversation the user has since re-entered. The chunk sequence is
	// invalidated first (even when nothing is outstanding), so a retired sequence never sends or plays more.
	invalidateSpeechSequence();
	if (!appState.ttsPending && !(appState.ttsLate && appState.pendingText)) return;
	if (appState.ttsTimer) clearTimeout(appState.ttsTimer);
	appState.ttsTimer = null;
	appState.ttsPending = false;
	appState.ttsLate = true;
	appState.retiredTtsGen = appState.ttsGen;
}

// A 0.1 s silent 16 kHz mono WAV, so the unlock play() has a real source.
function silentWavUrl() {
	const n = 1600;
	const buf = new ArrayBuffer(44 + n * 2);
	const v = new DataView(buf);
	const put = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
	put(0, "RIFF"); v.setUint32(4, 36 + n * 2, true); put(8, "WAVE"); put(12, "fmt ");
	v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
	v.setUint32(24, 16000, true); v.setUint32(28, 32000, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
	put(36, "data"); v.setUint32(40, n * 2, true);
	return URL.createObjectURL(new Blob([buf], { type: "audio/wav" }));
}

function unlockAudio() {
	if (appState.replyEl && !appState.replyEl.paused) return; // never interrupt audio that is playing
	if (!sinkFailed) {
		// Worklet default (S1b): create/resume the AudioContext inside the gesture. If init
		// fails, fall back to the element unlock so a later playback attempt still has a chance.
		ensureSink().then((s) => s.resumeCtx()).catch(() => { sinkFailed = true; sinkMode = "element"; elementUnlock(); });
		return;
	}
	elementUnlock();
}

function elementUnlock() {
	try {
		if (appState.replyEl && !appState.replyEl.paused) return; // never interrupt a reply that is playing
		if (!appState.replyEl || typeof appState.replyEl.play !== "function") appState.replyEl = new Audio();
		if (!appState.silentUrl) appState.silentUrl = silentWavUrl();
		appState.replyEl.muted = true;
		appState.replyEl.src = appState.silentUrl; // always the silent clip here, never a reply URL
		const p = appState.replyEl.play();
		// Only touch the element while it still holds the silent clip: a reply may have replaced it meanwhile.
		const done = () => {
			if (appState.replyEl.src !== appState.silentUrl) return;
			appState.replyEl.pause();
			appState.replyEl.currentTime = 0;
			appState.replyEl.muted = false;
		};
		if (p && typeof p.then === "function") p.then(done, done);
		else done();
	} catch {
		// Unlock is best effort; playWav reports a real autoplay block.
	}
}

// Gesture-resume for an autoplay-blocked conversation chunk: unlockAudio seeds the shared element
// from the Conversation click, but after a long think+generation the first play() can still reject
// NotAllowedError. That chunk is retained (pendingBlockedPlay) instead of settling/exiting; the next
// genuine gesture unlocks the element and replays the retained chunk through playSpeechChunk, whose
// onended continues the sequence normally. The listeners are capture-phase and passive (never
// preventDefault), registered exactly once here, and no-op unless a blocked chunk is waiting.
function resumeBlockedPlayOnGesture(e) {
	if (e?.target instanceof Element && e.target.closest("#convo")) return;
	if (!appState.pendingBlockedPlay || !appState.convoOn) return;
	if (appState.replyEl && !appState.replyEl.paused) return; // never interrupt audio that is already playing (unlockAudio guards the same way)
	const blocked = appState.pendingBlockedPlay;
	const state = blocked.state;
	if (!isValidSpeechSequence(state) || state.gen !== blocked.seqGen || state.playGen !== blocked.playGen || blocked.cgen !== appState.convoGen) {
		appState.pendingBlockedPlay = null; // the blocked sequence was superseded/invalidated: a late gesture is a no-op
		return;
	}
	appState.pendingBlockedPlay = null;
	state.gestureResumed = true; // one gesture-resume per sequence: a second block of the replayed chunk fails terminally
	unlockAudio();
	playSpeechChunk(state, blocked.index);
}

function armGestureResumeListeners() {
	if (appState.gestureResumeArmed) return;
	appState.gestureResumeArmed = true;
	for (const type of ["pointerdown", "keydown", "touchend"]) document.addEventListener(type, resumeBlockedPlayOnGesture, { capture: true, passive: true });
}

function isShim(el) {
	return !!el && typeof el.play !== "function";
}

function setReplyPaused(paused) {
	if (isShim(appState.replyEl)) appState.replyEl.paused = paused;
}

function echoFallbackEnabled() {
	try { return globalThis.localStorage?.getItem("pdw.echoFallback") === "1"; } catch { return false; }
}

function ensureSink() {
	if (sink) return Promise.resolve(sink);
	if (sinkFailed) return Promise.reject(new Error("worklet sink unavailable"));
	if (!sinkPromise) {
		sinkPromise = Promise.resolve().then(() => makeWorkletSink({ onPlayed: handleSinkPlayed, echoFallback: echoFallbackEnabled() })).then((s) => {
			sink = s;
			sinkMode = "worklet";
			appState.replyEl = { paused: true }; // player-owned shim; capture.js only reads .paused
			return s;
		}).catch((e) => { sinkFailed = true; sinkMode = "element"; sinkPromise = null; throw e; });
	}
	return sinkPromise;
}

// Stale-report guard (review F2): reports carry only a cumulative count, and one generated
// before a clear() can be delivered after the next playback owns the sink. Legitimate
// post-clear reports are strictly increasing, never exceed what was pushed, and the first
// one lands in [2400, 2527] (100ms prime, reports every 100ms plus a final drain report),
// with later gaps of at most 2527 samples. Anything else belongs to the previous playback.
function acceptPlayedReport(cumPlayed, holder, maxPushed) {
	if (typeof cumPlayed !== "number" || !Number.isFinite(cumPlayed)) return false;
	if (cumPlayed <= holder.repReported || cumPlayed > maxPushed) return false;
	if (!holder.repSynced) {
		if (cumPlayed < 2400 || cumPlayed > 2527) return false;
		holder.repSynced = true;
	} else if (cumPlayed - holder.repReported > 2527) return false;
	holder.repReported = cumPlayed;
	return true;
}

function handleSinkPlayed(cumPlayed) {
	if (typeof cumPlayed !== "number") return;
	const ctx = activeCtx;
	if (!ctx) return;
	if (ctx.kind === "seq") {
		const state = ctx.state;
		if (!isValidSpeechSequence(state)) return;
		if (!acceptPlayedReport(cumPlayed, state, state.cumPushed)) return;
		if (cumPlayed > 0 && !state.firstSoundMarked) { state.firstSoundMarked = true; markFirstSoundPlayed?.(); }
		while (state.boundaryIdx < state.boundaries.length) {
			const boundary = state.boundaries[state.boundaryIdx];
			if (boundary === undefined || boundary === null || cumPlayed < boundary) break;
			const finished = state.boundaryIdx;
			state.boundaryIdx++;
			advanceSpeechPlayback(state, finished);
			if (!isValidSpeechSequence(state) || activeCtx !== ctx) break;
		}
		return;
	}
	if (ctx.kind === "stream") {
		const st = streamTurns.get(ctx.turnId);
		if (!st) return;
		if (!acceptPlayedReport(cumPlayed, st, st.pushed)) return;
		st.played = cumPlayed;
		if (cumPlayed > 0 && !st.textPlayedSent) {
			let sent;
			try { sent = deps.sendReplyTextPlayed?.(st.turnId); } catch { sent = false; }
			if (sent !== false) st.textPlayedSent = true; // retry on the next report if the send failed
		}
		if (st.ended && cumPlayed >= st.pushed) finishStream(st);
	}
}

function finishStream(st) {
	deps.debug?.finaliseReplyTurn("stream:" + st.turnId, "ended"); // VF3 (idempotent: handleReplyEnd may finalise first)
	setReplyPaused(true);
	if (activeCtx && activeCtx.kind === "stream" && activeCtx.turnId === st.turnId) {
		activeCtx = null;
		try { sink?.clear(); } catch { /* already gone */ }
	}
	st.live = false;
}

function payloadToPcm16(payload) {
	if (payload instanceof Int16Array) return payload;
	let bytes;
	if (payload instanceof ArrayBuffer) bytes = new Uint8Array(payload);
	else if (ArrayBuffer.isView(payload)) bytes = new Uint8Array(payload.buffer, payload.byteOffset, payload.byteLength);
	else return new Int16Array(0);
	const n = bytes.byteLength >> 1;
	const out = new Int16Array(n);
	const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	for (let i = 0; i < n; i++) out[i] = dv.getInt16(i * 2, true);
	return out;
}

function pauseSpeechElement() {
	for (const st of streamTurns.values()) { deps.debug?.finaliseReplyTurn("stream:" + st.turnId, "cancelled"); st.live = false; st.pending.length = 0; st.cancelled = true; } // stop cancels streamed turns in every sink mode (review F3c); VF3 M1: finalise debug audio here (idempotent)
	if (sinkMode === "worklet" && sink) {
		try { sink.clear(); } catch { /* already gone */ }
		activeCtx = null;
		for (const st of streamTurns.values()) st.live = false;
		setReplyPaused(true);
		if (appState.audioUrl) URL.revokeObjectURL(appState.audioUrl);
		appState.audioUrl = null;
		return;
	}
	// Low-level element pause only (no sequence invalidation): internal playback transitions use this
	// so starting the next chunk of a sequence cannot invalidate that same sequence. External stops
	// go through stopSpeech below.
	if (appState.audioEl) appState.audioEl.pause();
	if (appState.audioUrl) URL.revokeObjectURL(appState.audioUrl);
	appState.audioUrl = null;
}

function stopSpeech() {
	invalidateSpeechSequence();
	pauseSpeechElement();
}

function playBytes(samples, text, gen, options = {}) {
	if (gen === undefined) gen = ++appState.playSeq;
	const cgen = appState.convoGen; // a barge-in/exit after this playback starts supersedes its reporting below
	pauseSpeechElement();
	try {
		const floats = new Float32Array(samples.length);
		for (let i = 0; i < samples.length; i++) floats[i] = samples[i] / 32768;
		appState.audioUrl = URL.createObjectURL(encodeWav(floats, 24000));
	} catch {
		setVoiceMsg("The speech server returned audio this browser could not play.");
		if (options.onFailure) options.onFailure();
		else if (settleConversation()) exitConversation();
		return false;
	}
	if (!appState.replyEl || typeof appState.replyEl.play !== "function") appState.replyEl = new Audio();
	appState.audioEl = appState.replyEl;
	appState.audioEl.muted = false;
	appState.audioEl.src = appState.audioUrl;
	let reported = false;
	const report = (msg) => {
		if (reported || gen !== appState.playSeq || cgen !== appState.convoGen) return;
		reported = true;
		setVoiceMsg(msg);
		if (options.onFailure) options.onFailure();
		else if (settleConversation()) exitConversation();
	};
	appState.audioEl.onended = () => { if (gen === appState.playSeq && cgen === appState.convoGen) { pauseSpeechElement(); if (options.onEnded) options.onEnded(); else advanceConversation(); } };
	appState.audioEl.onerror = () => report("Playback failed.");
	markFirstSoundPlayed?.();
	const p = appState.audioEl.play();
	if (appState.convoOn && appState.convoPhase === "speak-waiting" && gen === appState.playSeq && cgen === appState.convoGen) { appState.convoPhase = "speaking"; refreshConvoBtn(); }
	if (p) p.then(undefined, (e) => {
		if (e && e.name === "NotAllowedError") {
			// Conversation (auto) sequences get one gesture-resume: retain the blocked chunk and wait
			// for a tap instead of reporting/settling/exiting. Manual playback (onBlocked declines)
			// keeps today's exact blocked message and failure path below.
			const retained = !reported && gen === appState.playSeq && cgen === appState.convoGen && options.onBlocked ? options.onBlocked() : false;
			if (retained) { reported = true; return; }
			report("Playback was blocked.");
		}
		else report(`Playback failed (${(e && e.name) || "error"}).`);
	});
	return true;
}

function newSpeechSequenceState(text, chunks, samples, auto, fromCache, emotion = "", voiceKey = "") {
	return {
		gen: ++appState.speechSeqGen, playGen: null, playCgen: null, text, chunks, samples, auto: !!auto, fromCache: !!fromCache, gestureResumed: false,
		// Emotion tag snapshotted in speakText: every chunk is sent with this tag inside its text, and the
		// completed sequence is cached under speechCacheKey(text, emotion), never under another tag.
		emotion: typeof emotion === "string" ? emotion : "",
		voiceKey: typeof voiceKey === "string" ? voiceKey : "",
		dead: false, nextToSend: fromCache ? chunks.length : 0, inFlight: -1, nextToPlay: 0, playingIndex: -1, started: false,
		sinkLive: false, sinkPushed: [], boundaries: [], cumPushed: 0, boundaryIdx: 0, firstSoundMarked: false, repReported: 0, repSynced: false, padded: false,
	};
}

function storeCachedSpeech(state) {
	// Only a complete sequence is cached, and only within the chunk/byte caps; an over-cap sequence still plays.
	if (state.chunks.length > SPEECH_CACHE_MAX_CHUNKS) return;
	let total = 0;
	for (const samples of state.samples) {
		if (!samples) return;
		total += samples.length * 2;
		if (total > SPEECH_CACHE_MAX_BYTES) return;
	}
	appState.cachedSpeech = { text: state.text, samples: state.samples.slice() };
	appState.cachedSpeechKey = speechCacheKey(state.text, state.emotion, state.voiceKey || speechVoiceKey(appState.current));
}

function failSpeechSequence(state) {
	// Sequence failure (the caller has set today's message: playBytes has already reported it, and the
	// chunk decode catch sets the cannot-play message before calling here): drop buffered chunks, stop
	// playback, then settle+exit exactly as a single-chunk playback failure did. A chunk still in flight
	// keeps ttsPending/pendingText, so its late audio is consumed by the retired/discard branches (the
	// auto path retires it via exitConversation) and is never played or cached as a partial sequence.
	if (!isValidSpeechSequence(state)) return;
	pauseSpeechElement();
	invalidateSpeechSequence();
	if (settleConversation()) exitConversation();
}

function advanceSpeechPlayback(state, finishedIndex) {
	// Intermediate onended: play the next buffered chunk in this sequence, or wait for the in-flight
	// chunk (phase stays "speaking" for auto). Only the final chunk's onended settles/advances.
	if (!isValidSpeechSequence(state)) return;
	if (state.playingIndex !== finishedIndex) return;
	if (finishedIndex === state.chunks.length - 1) {
		const useWorklet = sinkMode === "worklet" && !!sink && state.sinkLive;
		invalidateSpeechSequence();
		appState.deadSpeechChunks = null;
		if (useWorklet) {
			if (activeCtx && activeCtx.kind === "seq" && activeCtx.state === state) activeCtx = null;
			try { sink.clear(); } catch { /* already gone */ }
			setReplyPaused(true);
		}
		advanceConversation();
		return;
	}
	state.nextToPlay = finishedIndex + 1;
	if (sinkMode === "worklet" && sink && state.sinkLive) {
		// Gapless: the next chunk is already queued in the sink (pushed when it landed);
		// crossing this boundary only moves bookkeeping and pumps the depth-1 prefetch.
		state.playingIndex = finishedIndex + 1;
		if (state.samples[state.nextToPlay] && !state.sinkPushed[state.nextToPlay]) pushChunkToSink(state, state.nextToPlay);
		if (!state.fromCache && state.inFlight < 0 && state.nextToSend < state.chunks.length) sendSpeechChunk(state, state.nextToSend);
		return;
	}
	state.playingIndex = -1;
	if (state.samples[state.nextToPlay]) playSpeechChunk(state, state.nextToPlay);
}

function retainBlockedPlay(state, index) {
	// Retain an autoplay-blocked conversation chunk for gesture-resume (see resumeBlockedPlayOnGesture):
	// the bytes stay in the sequence state (a buffered next chunk stays buffered) and the phase stays
	// "speaking" — no settle, no exit, no failure. Declines (returns false) for manual sequences, an
	// invalidated sequence, or a sequence that already consumed its one gesture-resume, so playBytes
	// falls through to today's blocked report and failSpeechSequence.
	if (!state.auto || state.gestureResumed || !isValidSpeechSequence(state)) return false;
	appState.pendingBlockedPlay = { state, seqGen: state.gen, index, playGen: state.playGen, cgen: appState.convoGen };
	setVoiceMsg("Playback blocked by the browser — tap anywhere to continue.");
	return true;
}

function pushChunkToSink(state, index) {
	if (!sink || sinkMode !== "worklet") return false;
	const samples = state.samples[index];
	if (!samples || state.sinkPushed[index]) return !!samples;
	sink.push(samples);
	state.sinkPushed[index] = true;
	state.cumPushed += samples.length;
	state.boundaries[index] = state.cumPushed;
	if (index === state.chunks.length - 1) storeCachedSpeech(state);
	if (index === state.chunks.length - 1 && !state.padded && state.cumPushed < 2400) {
		// Complete utterance shorter than the 100ms prime: pad with silence so playback can
		// start; the boundary above stays at the true chunk end and completion clears the pad.
		const pad = new Int16Array(2400 - state.cumPushed);
		sink.push(pad);
		state.cumPushed += pad.length;
		state.padded = true;
	}
	return true;
}

function flushLanded(state, fromIndex) {
	for (let i = fromIndex; i < state.samples.length; i++) {
		if (!state.samples[i]) break;
		pushChunkToSink(state, i);
	}
}

async function startWorkletChunk(state, index) {
	const s = sink;
	if (!s) return;
	if (!state.sinkLive) {
		if (s.ctx && (s.ctx.state === "suspended" || s.ctx.state === "interrupted")) { try { await s.resumeCtx(); } catch { /* rechecked below */ } }
		if (!isValidSpeechSequence(state)) return;
		if (s.ctx && (s.ctx.state === "suspended" || s.ctx.state === "interrupted")) {
			const retained = retainBlockedPlay(state, index);
			if (!retained) {
				if (state.playGen === null) state.playGen = ++appState.playSeq;
				setVoiceMsg("Playback was blocked.");
				failSpeechSequence(state);
			}
			return;
		}
		for (const st of streamTurns.values()) { st.live = false; st.pending.length = 0; st.cancelled = true; } // seq supersedes streams (review F3)
		sink.clear();
		state.cumPushed = 0;
		state.boundaries = [];
		state.sinkPushed = new Array(state.chunks.length).fill(false);
		state.boundaryIdx = 0;
		state.firstSoundMarked = false;
		state.repReported = 0;
		state.repSynced = false;
		state.padded = false;
		state.sinkLive = true;
		activeCtx = { kind: "seq", state };
		setReplyPaused(false);
	}
	if (!isValidSpeechSequence(state)) return;
	if (appState.convoOn && appState.convoPhase === "speak-waiting" && state.playGen === appState.playSeq && state.playCgen === appState.convoGen) { appState.convoPhase = "speaking"; refreshConvoBtn(); }
	flushLanded(state, index);
	if (!state.fromCache && state.inFlight < 0 && state.nextToSend < state.chunks.length) sendSpeechChunk(state, state.nextToSend);
}

function playSpeechChunk(state, index) {
	if (!isValidSpeechSequence(state)) return;
	if (!state.samples[index]) return;
	if (state.playGen === null) state.playGen = ++appState.playSeq; // one playSeq is allocated per sequence, at its first playback
	state.playCgen = appState.convoGen;
	state.started = true;
	state.playingIndex = index;
	state.nextToPlay = index + 1;
	if (sink && sinkMode === "worklet") { void startWorkletChunk(state, index); return; }
	if (sinkFailed) { playElementChunk(state, index); return; }
	ensureSink().then(() => { if (isValidSpeechSequence(state)) void startWorkletChunk(state, index); }).catch(() => { if (isValidSpeechSequence(state)) playElementChunk(state, index); });
}

function playElementChunk(state, index) {
	const ok = playBytes(state.samples[index], state.text, state.playGen, {
		onEnded: () => advanceSpeechPlayback(state, index),
		onFailure: () => failSpeechSequence(state),
		onBlocked: () => retainBlockedPlay(state, index),
	});
	if (!ok) return;
	if (index === state.chunks.length - 1) storeCachedSpeech(state);
	// Depth-1 prefetch: a chunk starting playback sends the next unsent chunk (one in flight ahead),
	// so a chunk that lands while an earlier one plays is buffered without sending further ahead.
	if (!state.fromCache && state.inFlight < 0 && state.nextToSend < state.chunks.length) {
		sendSpeechChunk(state, state.nextToSend);
	}
}

function sendSpeechChunk(state, index) {
	// Send one chunk and re-arm the per-chunk watchdog (today's 390s semantics on expiry). Attribution is
	// by send order within the turn: at most one voice-tts is outstanding at a time.
	if (!isValidSpeechSequence(state)) return false;
	if (appState.ttsPending) return false;
	// Tag this chunk at send time: the tag rides inside the voice-tts text (the WS shape is unchanged) and
	// the speech server consumes it. Tagging in place records exactly what was sent; each index is sent
	// once, and applyEmotionTag never stacks a second prefix, so the stored chunk stays single-tagged.
	state.chunks[index] = applyEmotionTag(state.chunks[index], state.emotion);
	try {
		sendVoiceTts(state.chunks[index]);
	} catch {
		appState.ttsGen++;
		if (appState.ttsTimer) clearTimeout(appState.ttsTimer);
		appState.ttsTimer = null;
		appState.ttsPending = false;
		appState.pendingText = null;
		appState.pendingSpeechTag = "";
		appState.pendingSpeechVoiceKey = "";
		appState.ttsLate = false;
		appState.retiredTtsGen = null;
		const started = state.started;
		if (started) pauseSpeechElement();
		invalidateSpeechSequence();
		appState.deadSpeechChunks = null;
		setVoiceMsg("The speech request could not be sent.");
		if (started) { if (settleConversation()) exitConversation(); }
		else settleConversation();
		return false;
	}
	appState.ttsPending = true;
	appState.pendingText = state.text;
	appState.pendingSpeechTag = state.emotion || "";
	appState.pendingSpeechVoiceKey = state.voiceKey || speechVoiceKey(appState.current);
	appState.ttsLate = false;
	appState.retiredTtsGen = null;
	state.inFlight = index;
	state.nextToSend = index + 1;
	if (!state.started) setVoiceMsg("Reading…");
	const gen = ++appState.ttsGen;
	if (appState.ttsTimer) clearTimeout(appState.ttsTimer);
	appState.ttsTimer = setTimeout(() => {
		if (gen !== appState.ttsGen) return;
		appState.ttsTimer = null;
		appState.ttsPending = false;
		appState.ttsLate = true;
		if (isValidSpeechSequence(state)) invalidateSpeechSequence(); // pendingText kept for the late chunk
		setVoiceMsg("Reading… took too long.");
		if (appState.convoOn) exitConversation();
	}, SPEAK_TIMEOUT_MS);
	return true;
}

function handleSpeechAudio(audio) {
	// A normal (not retired, not watchdog-late) voice-audio landing for the one outstanding chunk.
	const state = appState.speechSeqState;
	const expected = state && isValidSpeechSequence(state) ? state.inFlight : -1;
	if (!state || expected < 0) {
		// Its sequence already died (playback failure, a superseding replay, a stop): discard it quietly,
		// caching only a single chunk exactly as the retired branch does — never play, never exit.
		const discardedChunks = appState.deadSpeechChunks;
		const discardedText = appState.pendingText;
		const discardedTag = appState.pendingSpeechTag;
		const discardedVoiceKey = appState.pendingSpeechVoiceKey;
		appState.pendingText = null;
		appState.pendingSpeechTag = "";
		appState.pendingSpeechVoiceKey = "";
		appState.ttsLate = false;
		appState.deadSpeechChunks = null;
		if (discardedChunks === 1 && discardedText) {
			try {
				const samples = wavToPcm16(Uint8Array.from(atob(audio), (c) => c.charCodeAt(0)));
				appState.cachedSpeech = { text: discardedText, samples: [samples] };
				appState.cachedSpeechKey = speechCacheKey(discardedText, discardedTag, discardedVoiceKey || speechVoiceKey(appState.current));
			} catch {
				if (!appState.convoOn) setVoiceMsg("The speech server returned audio this browser could not play.");
			}
		}
		return;
	}
	state.inFlight = -1;
	let samples;
	try {
		const bytes = Uint8Array.from(atob(audio), (c) => c.charCodeAt(0));
		samples = wavToPcm16(bytes);
	} catch {
		if (state.playGen === null) state.playGen = ++appState.playSeq;
		appState.pendingText = null;
		appState.pendingSpeechTag = "";
		appState.pendingSpeechVoiceKey = "";
		appState.ttsLate = false;
		setVoiceMsg("The speech server returned audio this browser could not play.");
		failSpeechSequence(state);
		return;
	}
	state.samples[expected] = samples;
	if (deps.debug) {
		if (!state.debugKey) state.debugKey = "seq:" + ++debugSeqCounter;
		deps.debug.noteReplyPcm(state.debugKey, samples); // VF3
	}
	appState.pendingText = expected === state.chunks.length - 1 ? null : state.text;
	if (expected === state.chunks.length - 1) appState.pendingSpeechTag = "";
	if (expected === state.chunks.length - 1) appState.pendingSpeechVoiceKey = "";
	setVoiceMsg("");
	if (state.playingIndex < 0 && state.nextToPlay === expected) playSpeechChunk(state, expected);
	else if (sink && sinkMode === "worklet" && activeCtx && activeCtx.kind === "seq" && activeCtx.state === state) pushChunkToSink(state, expected);
	// Otherwise the chunk is buffered ahead: element advance plays it via playSpeechChunk, and a
	// pending-init worklet start flushes the landed prefix when the sink becomes ready.
}

// The current TTS emotion tag from the settings payload (the same client-side state that carries ttsUrl/
// sttUrl), snapshotted at speakText start so a settings change mid-sequence cannot retag later chunks.
function snapshotTtsEmotion() {
	return speechEmotionTag(appState.current);
}

function flushStream(st) {
	if (!sink || sinkMode !== "worklet") return;
	if (st.cancelled) return;
	if (appState.speechSeqState && isValidSpeechSequence(appState.speechSeqState)) return; // a speakText sequence owns the sink (D4)
	if (!st.live) {
		for (const other of streamTurns.values()) { if (other !== st && other.live) { other.live = false; other.pending.length = 0; other.cancelled = true; } }
		st.repReported = 0;
		st.repSynced = false;
		sink.clear();
		st.live = true;
		activeCtx = { kind: "stream", turnId: st.turnId };
		setReplyPaused(false);
	}
	while (st.pending.length) sink.push(st.pending.shift());
	if (st.ended && st.played >= st.pushed) finishStream(st);
}

function handleReplyFrame(frame) {
	if (!frame || typeof frame.turnId !== "number") return;
	if (appState.speechSeqState && isValidSpeechSequence(appState.speechSeqState)) return; // dropped during a speakText sequence (D4; B1 arbitrates)
	let st = streamTurns.get(frame.turnId);
	if (!st) {
		st = { turnId: frame.turnId, pushed: 0, played: 0, ended: false, textPlayedSent: false, live: false, pending: [], cancelled: false, repReported: 0, repSynced: false };
		streamTurns.set(frame.turnId, st);
	}
	if (st.ended || st.cancelled) return; // late frames never resurrect a finished or stopped turn (review F3)
	const pcm = payloadToPcm16(frame.payload);
	if (pcm.length) deps.debug?.noteReplyPcm("stream:" + frame.turnId, pcm); // VF3: copy the played PCM before sink push/cancel paths
	if (pcm.length) { st.pending.push(pcm); st.pushed += pcm.length; }
	ensureSink().then(() => flushStream(st)).catch(() => { st.cancelled = true; st.pending.length = 0; st.pushed = 0; }); // element fallback cannot stream (review F5)
}

function handleReplyEnd(msg) {
	const turnId = typeof msg === "number" ? msg : msg?.turnId;
	if (typeof turnId !== "number") return;
	let st = streamTurns.get(turnId);
	if (!st) {
		st = { turnId, pushed: 0, played: 0, ended: false, textPlayedSent: false, live: false, pending: [], cancelled: false, repReported: 0, repSynced: false };
		streamTurns.set(turnId, st);
	}
	st.ended = true;
	deps.debug?.finaliseReplyTurn("stream:" + turnId, st.cancelled ? "cancelled" : "ended"); // VF3
	if (st.cancelled) { st.live = false; return; }
	if (st.pushed < 2400) { const pad = new Int16Array(2400 - st.pushed); st.pending.push(pad); st.pushed += pad.length; } // prime a short final utterance (review F1)
	if (sink && sinkMode === "worklet") flushStream(st);
	else if (st.played >= st.pushed) finishStream(st);
}

function speakText(text, auto = false) {
	// One chunk player for manual and auto speech: the cleaned text is split at SPEECH_CHUNK_CHARS and
	// played as a sequence (a single chunk is the degenerate case and behaves exactly as before).
	const clean = cleanForSpeech(text);
	if (!clean) return false;
	const emotion = snapshotTtsEmotion();
	const voiceKey = speechVoiceKey(appState.current);
	const chunks = splitSpeechChunks(clean, SPEECH_CHUNK_CHARS);
	if (appState.cachedSpeech && appState.cachedSpeech.text === clean && Array.isArray(appState.cachedSpeech.samples) && appState.cachedSpeech.samples.length === chunks.length) {
		if (appState.cachedSpeechKey === speechCacheKey(clean, emotion, voiceKey)) {
			// Cache hit: replay the complete sequence through the same player, with zero sends.
			const cachedSamples = appState.cachedSpeech.samples.slice();
			invalidateSpeechSequence();
			const state = newSpeechSequenceState(clean, chunks, cachedSamples, auto, true, emotion, voiceKey);
			appState.speechSeqState = state;
			playSpeechChunk(state, 0);
			return true;
		}
		// Same text cached under a different (or no) emotion tag: never replay it as this tag; fall
		// through and synthesize fresh below.
	}
	// At most one outstanding voice-tts at a time (one chunk of one sequence): this invariant is
	// load-bearing because WS responses carry no request id, so two outstanding requests would be
	// indistinguishable and chunk attribution by send order would break — the guards below refuse
	// to overwrite a pending or late/retired outstanding chunk.
	if (appState.ttsPending) {
		if (!auto) setVoiceMsg("Still reading the previous reply…");
		return false;
	}
	if (appState.ttsLate && appState.pendingText) {
		if (!auto) setVoiceMsg("The previous reply is still finishing.");
		return false;
	}
	if (!appState.ws || appState.ws.readyState !== WebSocket.OPEN) {
		setVoiceMsg("Not connected.");
		return false;
	}
	invalidateSpeechSequence(); // supersede any previous playback sequence (its element keeps playing until chunk 0 lands)
	appState.deadSpeechChunks = null;
	const state = newSpeechSequenceState(clean, chunks, new Array(chunks.length).fill(null), auto, false, emotion, voiceKey);
	appState.speechSeqState = state;
	return sendSpeechChunk(state, 0);
}
armGestureResumeListeners();
function currentPlayedCount() {
	if (activeCtx?.kind === "stream") return streamTurns.get(activeCtx.turnId)?.played ?? 0;
	if (activeCtx?.kind === "seq") return activeCtx.state.repReported ?? 0;
	return 0;
}

// B1 barge-in entry points: NON-destructive pause/resume of current playback.
// Unlike pauseSpeechElement (the stop path), these keep the sink queue, the
// speakText sequence and any streamed turn alive, so a cancelled or timed-out
// barge-in resumes from the paused point. Returns {played, turnId} (turnId is
// the streamed reply turn, else null) or null when nothing is playing.
function pausePlayback() {
	const shimPlaying = isShim(appState.replyEl) && appState.replyEl.paused === false;
	const elementPlaying = !!appState.audioEl && !appState.audioEl.paused;
	if (!shimPlaying && !elementPlaying) return null;
	const played = currentPlayedCount();
	const turnId = activeCtx?.kind === "stream" ? activeCtx.turnId : null;
	if (sinkMode === "worklet" && sink) {
		try { sink.pause(); } catch { return null; }
	} else if (appState.audioEl) {
		try { appState.audioEl.pause(); } catch { /* already paused */ }
	}
	setReplyPaused(true);
	return { played, turnId };
}

function resumePlayback() {
	if (sinkMode === "worklet" && sink) {
		try { sink.resume(); } catch { return false; }
		setReplyPaused(false);
		return true;
	}
	if (appState.audioEl) {
		try { const p = appState.audioEl.play(); if (p && typeof p.catch === "function") p.catch(() => {}); } catch { return false; }
		setReplyPaused(false);
		return true;
	}
	return false;
}

function isSpeaking() {
	return (isShim(appState.replyEl) && appState.replyEl.paused === false) || (!!appState.audioEl && !appState.audioEl.paused);
}
return { speakText, stopSpeech, invalidateSpeechSequence, retirePendingSpeech, finishVoiceWait, handleSpeechAudio, unlockAudio, handleReplyFrame, handleReplyEnd, pausePlayback, resumePlayback, playedSamples: currentPlayedCount, isSpeaking, streamedPlayed: (turnId) => streamTurns.get(turnId)?.played ?? 0 };
}
