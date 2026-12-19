// Voice socket client (PLAN V0-2): owns the /ws/voice WebSocket so STT/TTS and turn
// control never ride the main socket (a slow speech server would block its serial
// queue — Bug A). Class D driver like the other voice modules: identity, callbacks
// and socket construction are injected by app.js through deps; this module imports
// nothing. Turn ids: sendStt begins a new turn, sendTts reuses the current one (all
// chunks of a reply share a turn). Replies for an older turn or another chat are
// dropped here, mirroring the server-side gate. Binary frames: byte 0 kind (1 mic
// audio up, 2 reply audio down), bytes 1-4 turn uint32 LE, then PCM16 LE mono.

export function buildVoiceBinaryFrame(kind, turnId, payload) {
	const bytes = payload instanceof Uint8Array ? payload : new Uint8Array(payload);
	const out = new Uint8Array(5 + bytes.length);
	out[0] = kind;
	new DataView(out.buffer).setUint32(1, turnId >>> 0, true);
	out.set(bytes, 5);
	return out;
}

export function parseVoiceBinaryFrame(data) {
	let bytes;
	if (data instanceof ArrayBuffer) bytes = new Uint8Array(data);
	else if (ArrayBuffer.isView(data)) bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
	else return null;
	if (bytes.length < 5) return null;
	const kind = bytes[0];
	if (kind !== 1 && kind !== 2) return null;
	return { kind, turnId: new DataView(bytes.buffer, bytes.byteOffset).getUint32(1, true), payload: bytes.subarray(5) };
}

export function createVoiceSocket(deps) {
	const { getChatId, onText, onAudio, onError, onTurnClosed, onReplyFrame, onReplyEnd, onInterrupt } = deps;
	const now = deps.now ?? Date.now;
	const url = deps.url ?? (typeof location !== "undefined" ? `${location.protocol === "https:" ? "wss:" : "ws:"}//${location.host}/ws/voice` : "ws://127.0.0.1/ws/voice");
	const makeWebSocket = deps.makeWebSocket ?? ((u) => new WebSocket(u));
	let requestSeq = 0;
	const makeRequestId = deps.makeRequestId ?? (() => `voice-${++requestSeq}`);
	let ws = null;
	let turnSeq = 0;
	let currentTurnId = 0;
	let latestTurn = 0;
	const pendingSends = [];

	function sendJson(obj) {
		try {
			if (!ws) connect();
			if (!ws) return false;
			if (ws.readyState === 1) {
				ws.send(JSON.stringify(obj));
				return true;
			}
			// Still connecting (e.g. the first send after a reconnect): queue in
			// order and flush on open instead of silently dropping the send.
			if (ws.readyState === 0) {
				pendingSends.push(JSON.stringify(obj));
				return true;
			}
			return false;
		} catch {
			return false;
		}
	}

	function sendTimingFor(turnId, chatId, marks) {
		return sendJson({ type: "timing", turnId, chatId, marks });
	}

	function connect() {
		if (ws) return ws;
		let socket;
		try {
			socket = makeWebSocket(url);
		} catch {
			return null;
		}
		ws = socket;
		socket.onopen = () => {
			if (ws !== socket) return;
			const queued = pendingSends.splice(0, pendingSends.length);
			for (const text of queued) {
				try {
					socket.send(text);
				} catch {}
			}
		};
		socket.onmessage = (e) => handleMessageData(e.data, typeof e.data !== "string");
		socket.onclose = () => {
			// Identity check: a late close from a replaced socket must not
			// clobber the live one (close() + immediate reconnect).
			if (ws === socket) {
				ws = null;
				pendingSends.length = 0;
			}
		};
		socket.onerror = () => {};
		return ws;
	}

	function ensure() {
		if (ws && ws.readyState === 1) return true;
		if (!ws) connect();
		return ws !== null && ws.readyState === 1;
	}

	function close() {
		pendingSends.length = 0;
		const socket = ws;
		ws = null;
		try {
			socket?.close();
		} catch {}
	}

	function beginTurn() {
		currentTurnId = ++turnSeq;
		latestTurn = currentTurnId;
		sendJson({ type: "turn.start", turnId: currentTurnId, chatId: getChatId() });
		return currentTurnId;
	}

	function sendStt(audio, mime) {
		ensure();
		const turnId = beginTurn();
		const chatId = getChatId();
		const sent = sendJson({ type: "voice.stt", turnId, chatId, requestId: makeRequestId(), audio, mime });
		if (sent) sendTimingFor(turnId, chatId, { speechEnd: now() });
		return sent;
	}

	function sendTts(text) {
		ensure();
		if (!currentTurnId) beginTurn();
		return sendJson({ type: "voice.tts", turnId: currentTurnId, chatId: getChatId(), requestId: makeRequestId(), text });
	}

	function sendControl(type, extra = {}) {
		if (!currentTurnId) return false;
		return sendJson({ type, turnId: currentTurnId, chatId: getChatId(), ...extra });
	}

	// S1b (D1): streamed replies have no currentTurnId of their own (binary frames only
	// advance latestTurn), so reply.text-played carries the frame turn explicitly. Sent
	// once per streamed turn by the player at first played sample; counts stay page-local.
	function sendPlaybackPaused(turnId, playedSamples) {
		if (typeof turnId !== "number") return false;
		const extra = typeof playedSamples === "number" && Number.isFinite(playedSamples) && playedSamples >= 0 ? { playedSamples: Math.floor(playedSamples) } : {};
		return sendJson({ type: "playback.paused", turnId, chatId: getChatId(), ...extra });
	}

	function sendPlaybackResumed(turnId) {
		if (typeof turnId !== "number") return false;
		return sendJson({ type: "playback.resumed", turnId, chatId: getChatId() });
	}
	function sendReplyTextPlayed(turnId) {
		if (typeof turnId !== "number") return false;
		return sendJson({ type: "reply.text-played", turnId, chatId: getChatId() });
	}

	// Realtime mic PCM frames (kind 1) are fire-and-forget: queued sends would deliver
	// stale audio after a reconnect, so a frame only goes out on an open socket.
	function sendFrame(kind, turnId, payload) {
		if (!ws || ws.readyState !== 1) return false;
		try { ws.send(buildVoiceBinaryFrame(kind, turnId, payload)); return true; } catch { return false; }
	}

	function markTiming(field, ts = now(), turnId = currentTurnId) {
		if (!turnId) return false;
		return sendTimingFor(turnId, getChatId(), { [field]: ts });
	}

	function accept(msg) {
		// Chat check first: a future-turn message for another chat is dropped
		// without advancing latestTurn (it must not poison the current turn).
		if ("chatId" in msg && msg.chatId !== getChatId()) return false;
		if (typeof msg.turnId === "number") {
			if (msg.turnId < latestTurn) return false;
			if (msg.turnId > latestTurn) latestTurn = msg.turnId;
		}
		return true;
	}

	function handleMessageData(data, isBinary = false) {
		if (isBinary || ArrayBuffer.isView(data) || data instanceof ArrayBuffer) {
			const frame = parseVoiceBinaryFrame(data);
			if (!frame || frame.turnId < latestTurn) return null;
			if (frame.turnId > latestTurn) latestTurn = frame.turnId;
			if (frame.kind === 2) { onReplyFrame?.(frame); return frame; } // S1b: streamed reply PCM (24kHz mono) to the player
			return null;
		}
		let msg;
		try {
			msg = JSON.parse(typeof data === "string" ? data : String(data));
		} catch {
			return false;
		}
		if (!msg || typeof msg.type !== "string") return false;
		if (msg.type === "interrupt.confirm" || msg.type === "interrupt.cancel") {
			// B1: server decisions about the OLD reply turn arrive after the client began
			// the barge-in turn, so accept()'s freshness gate must not drop them;
			// barge-in.js validates turnId against its paused turn. Chat check applies.
			if ("chatId" in msg && msg.chatId !== getChatId()) return false;
			onInterrupt?.(msg);
			return true;
		}
		if (msg.type === "voice-text") {
			if (!accept(msg)) return false;
			if (typeof msg.turnId === "number") sendTimingFor(msg.turnId, msg.chatId, { transcriptReady: now() });
			onText?.(msg);
			return true;
		}
		if (msg.type === "voice-audio") {
			if (!accept(msg)) return false;
			if (typeof msg.turnId === "number") sendTimingFor(msg.turnId, msg.chatId, { firstTtsAudioByte: now() });
			onAudio?.(msg);
			return true;
		}
		if (msg.type === "turn.closed") {
			if (!accept(msg)) return false;
			onTurnClosed?.(msg);
			return true;
		}
				if (msg.type === "reply.end") {
			if (!accept(msg)) return false;
			onReplyEnd?.(msg);
			return true;
		}
		if (msg.type === "result") {
			if (typeof msg.turnId === "number" && !accept(msg)) return false;
			onError?.(msg);
			return true;
		}
		return false;
	}

	return { connect, close, ensure, sendStt, sendTts, sendControl, sendFrame, markTiming, beginTurn, handleMessageData, sendReplyTextPlayed, sendPlaybackPaused, sendPlaybackResumed, currentTurnId: () => currentTurnId };
}
