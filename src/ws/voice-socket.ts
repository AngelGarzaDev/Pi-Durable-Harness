// Voice socket (/ws/voice, PLAN V0-2): STT/TTS and turn control on their own WebSocket
// so a slow speech server (120s STT / 360s TTS timeouts) can never block the main
// socket's serial queue (Bug A). The session core (createVoiceSocketSession) carries
// all of the logic and needs no real socket, so unit tests drive it directly;
// attachVoiceSocket wires it to a ws server with the same 25s ping/terminate
// heartbeat as the main socket. Superseding a request aborts the older one silently
// (no reply): the client has already moved to a newer turn/request.
import { MAX_AUDIO_BYTES, VoiceError } from "../integrations/voice.js";
import { VoiceTimingCollector } from "../voice/timing.js";
import { TurnTranscriber } from "../voice/transcriber.js";
import { InterruptController, heardNote, type HeardTimelineEntry } from "../voice/interrupt.js";
import { TurnEndController, type TurnEndReason } from "../voice/turn.js";
import type { VoiceChatId, VoiceClientMessage, VoiceServerMessage, VoiceTimingMarks } from "../../shared/protocol.js";
import type { WebSocket, WebSocketServer } from "ws";

export interface VoiceClientLike {
	transcribe(audio: Buffer, mime: string, language: string, signal?: AbortSignal): Promise<string>;
	speak(text: string, signal?: AbortSignal): Promise<Buffer>;
}

export interface VoiceReplyRequest {
	turnId: number;
	chatId: VoiceChatId;
	signal: AbortSignal;
	send: (msg: VoiceServerMessage) => void;
	sendAudio: (frame: Buffer) => void;
}

export interface VoiceSocketDeps {
	getVoiceClient: () => VoiceClientLike;
	send: (msg: VoiceServerMessage) => void;
	publicError: (error: unknown) => string;
	now?: () => number;
	log?: (line: string) => void;
	// S1a streaming reply speech: binary kind-2 frames out, and the speaker attached
	// to the chat's live run. Both optional and additive: sessions without them keep
	// the V0-2 reply.start stub behaviour exactly (the base64 voice.tts path is live).
	sendAudio?: (frame: Buffer) => void;
	startReply?: (request: VoiceReplyRequest) => Promise<void>;
	getTurnClient?: () => { check: (pcm: Buffer) => Promise<{ done: boolean }> };
	turnFallbackSilenceMs?: number;
	submitSpoken?: (chatId: VoiceChatId, text: string) => void | Promise<void>;
	// B2 server barge-in (present only when wired; unwired sessions keep the
	// playback.paused stub behaviour exactly): mode from config, the run stop
	// for stop mode, and the interrupted reply audio timeline for heard-text.
	interruptMode?: "stop" | "steer";
	stopRun?: (chatId: VoiceChatId) => void | Promise<void>;
	getReplyTimeline?: (chatId: VoiceChatId) => readonly HeardTimelineEntry[] | undefined;
	interruptTimeoutMs?: number;
}

export interface VoiceSocketSession {
	handleMessage(data: unknown, isBinary: boolean): Promise<void>;
	close(): void;
}

// Binary frames: byte 0 kind (1 mic audio up, 2 reply audio down), bytes 1-4 turn
// uint32 LE, then PCM16 LE mono (16 kHz up / 24 kHz down). Parsed and stubbed in
// V0-2; base64 JSON remains the live STT/TTS path.
export interface VoiceBinaryFrame {
	kind: number;
	turnId: number;
	payload: Buffer;
}

export function parseVoiceBinaryFrame(data: unknown): VoiceBinaryFrame | null {
	let bytes: Buffer;
	if (Buffer.isBuffer(data)) bytes = data;
	else if (data instanceof Uint8Array) bytes = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
	else if (data instanceof ArrayBuffer) bytes = Buffer.from(new Uint8Array(data));
	else return null;
	if (bytes.length < 5) return null;
	const kind = bytes[0];
	if (kind !== 1 && kind !== 2) return null;
	return { kind, turnId: bytes.readUInt32LE(1), payload: Buffer.from(bytes.subarray(5)) };
}

export function buildVoiceBinaryFrame(kind: number, turnId: number, payload: Uint8Array): Buffer {
	const out = Buffer.alloc(5 + payload.length);
	out[0] = kind;
	out.writeUInt32LE(turnId >>> 0, 1);
	out.set(payload, 5);
	return out;
}

const CONTROL_TYPES = new Set([
	"turn.start", "turn.end", "turn.closed", "transcript.partial", "transcript.final",
	"reply.start", "reply.end", "reply.text-played", "playback.paused", "playback.resumed",
	"interrupt.confirm", "interrupt.cancel", "timing",
]);
const TURN_END_REASONS = new Set(["silence", "model", "manual", "cap"]);

function isAbortError(error: unknown): boolean {
	return error instanceof Error && error.name === "AbortError";
}

function validRequestId(value: unknown): string | undefined {
	return typeof value === "string" && value.length >= 1 && value.length <= 128 ? value : undefined;
}

function parseTurnId(value: unknown): number | undefined {
	return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 0xffffffff ? value : undefined;
}

function parseChatId(value: unknown): VoiceChatId | undefined {
	// undefined marks invalid; null is a valid chatId (no chat open).
	if (value === null) return null;
	if (typeof value === "number" && Number.isFinite(value)) return value;
	if (typeof value === "string" && value.length <= 256) return value;
	return undefined;
}

interface Inflight {
	turnId: number;
	chatId: VoiceChatId;
	requestId?: string;
	controller: AbortController;
}

export function createVoiceSocketSession(deps: VoiceSocketDeps): VoiceSocketSession {
	const now = deps.now ?? Date.now;
	const log = deps.log ?? ((line: string) => console.log(line));
	const timing = new VoiceTimingCollector();
	let latestTurnId = -1;
	let activeChatId: VoiceChatId = null;
	let activeChatSet = false;
	let stt: Inflight | undefined;
	let tts: Inflight | undefined;
	let reply: Inflight | undefined;

	const sendError = (error: string, ids: { turnId?: number; chatId?: VoiceChatId; requestId?: string }): void => {
		deps.send({
			type: "result", ok: false, error,
			...(ids.turnId !== undefined ? { turnId: ids.turnId } : {}),
			...(ids.chatId !== undefined ? { chatId: ids.chatId } : {}),
			...(ids.requestId !== undefined ? { requestId: ids.requestId } : {}),
		});
	};

	const abortStt = (): void => {
		if (stt !== undefined) { stt.controller.abort(); stt = undefined; }
	};
	const abortTts = (): void => {
		if (tts !== undefined) { tts.controller.abort(); tts = undefined; }
	};
	const abortReply = (): void => {
		if (reply !== undefined) { reply.controller.abort(); reply = undefined; }
	};
	const abortBoth = (): void => { abortStt(); abortTts(); abortReply(); };

	// Heard-notes whose barge turn closed without submitting (empty final),
	// per chat: retained until that chat's next spoken submit consumes the prefix.
	const retainedHeardNotes = new Map<string, string>();
	// B2 confirm in stop mode: the run stop is serialized ahead of the barge turn's
	// spoken submit and its reply.start, so the new speaker can never attach to (and
	// speak) the still-live previous generation. Set only while a stop is in flight.
	let pendingStop: Promise<void> | undefined;

	// B2: the decision window opens on playback.paused (old reply turn) and the
	// barge turn adopts on the first newer turn. While undecided, superseding
	// must not abort the reply in flight (a cancel resumes its playback); on
	// confirm the reply/TTS abort here and stopRun ends the run in stop mode.
	const interrupt: InterruptController | undefined =
		deps.interruptMode !== undefined || deps.stopRun !== undefined || deps.getReplyTimeline !== undefined
			? new InterruptController({
				timeoutMs: deps.interruptTimeoutMs,
				sendDecision: (decision, info) => {
					if (decision === "confirm") deps.send({ type: "interrupt.confirm", turnId: info.oldTurnId, chatId: info.chatId });
					else deps.send({ type: "interrupt.cancel", turnId: info.oldTurnId, chatId: info.chatId });
					log(`voice interrupt ${decision} oldTurn=${info.oldTurnId} bargeTurn=${info.bargeTurnId ?? "-"} chat=${String(info.chatId)}`);
				},
				onConfirm: (info) => {
					abortReply();
					abortTts();
					const note = heardNote(deps.getReplyTimeline?.(info.chatId), info.playedSamples);
					if (note) retainedHeardNotes.set(String(info.chatId), note); // survives an empty barge close: prefixes the NEXT spoken submit
					if (deps.interruptMode !== "steer" && deps.stopRun !== undefined) {
						const stopRun = deps.stopRun;
						const stop = Promise.resolve()
							.then(() => stopRun(info.chatId))
							.catch((error: unknown) => log(`voice interrupt stopRun failed turn=${info.oldTurnId}: ${deps.publicError(error)}`));
						pendingStop = stop;
						void stop.then(() => { if (pendingStop === stop) pendingStop = undefined; });
					}
					return note;
				},
			})
			: undefined;

	const supersedeAbort = (incomingTurnId: number): void => {
		if (interrupt?.isAwaitingAdoption(incomingTurnId)) {
			interrupt.adoptTurn(incomingTurnId);
			abortStt(); // B2: TTS/reply in flight survive until the decision (confirm aborts both)
			return;
		}
		if (interrupt !== undefined) {
			const bargeTurnId = interrupt.info.bargeTurnId;
			if (bargeTurnId !== undefined && incomingTurnId !== bargeTurnId) interrupt.clearForTurn(bargeTurnId);
			else interrupt.discardPending();
		}
		abortBoth();
	};

	// T1 binary-turn buffer (PLAN T1): binary mic frames (kind 1) for the latest turn are
	// buffered here, transcribed early every 2 s of new audio, and closed through the
	// turn controller (silence -> last-8s turn-service check, manual/cap/model -> at once).
	// Buffering only starts when the turn deps are wired (D4), so unwired sockets keep
	// the V0-2 stub behaviour for turn.* messages.
	let bufferTranscriber: TurnTranscriber | undefined;
	let bufferController: TurnEndController | undefined;
	let bufferTurnId = -1;
	let bufferChatId: VoiceChatId = null;
	let closingTurn = false;
	// The transcriber detached by an in-flight closeTurn, a close queued while a previous
	// turn finishes (latest reason wins), and the session-closed guard (no transcript,
	// no submit after the socket goes away).
	let finishingTranscriber: TurnTranscriber | undefined;
	let pendingClose: TurnEndReason | undefined;
	let sessionClosed = false;

	const disposeBuffer = (): void => {
		bufferTranscriber?.dispose();
		bufferController?.dispose();
		finishingTranscriber?.dispose();
		finishingTranscriber = undefined;
		pendingClose = undefined;
		bufferTranscriber = undefined;
		bufferController = undefined;
		bufferTurnId = -1;
		bufferChatId = null;
	};

	const closeTurn = async (reason: TurnEndReason): Promise<void> => {
		if (closingTurn) {
			// A previous turn is still finishing: queue this turn's close (latest reason wins)
			// instead of dropping it. The finishing turn's finally re-invokes closeTurn.
			pendingClose = reason;
			return;
		}
		const tr = bufferTranscriber;
		const ctl = bufferController;
		if (tr === undefined || ctl === undefined) return;
		closingTurn = true;
		const turnId = bufferTurnId;
		const chatId = bufferChatId;
		bufferTranscriber = undefined;
		bufferController = undefined;
		bufferTurnId = -1;
		bufferChatId = null;
		finishingTranscriber = tr;
		ctl.dispose();
		// Binary turns have no server-side speechEnd yet; the close start is the speech end
		// (first-write-wins, so a client-reported mark still beats this).
		timing.mark(turnId, chatId, "speechEnd", now());
		let bufferedBytes = 0;
		try {
			bufferedBytes = tr.bufferedBytes;
			const text = await tr.finish();
			if (!sessionClosed && turnId === latestTurnId) {
				timing.mark(turnId, chatId, "transcriptReady", now());
				// B2: settle a barge window for this turn before turn.closed goes out
				// (a cancelled barge turn's words are dropped, never submitted).
				let submitText = text;
				let bargeDecision: string | undefined;
				if (interrupt?.isBargeTurn(turnId)) {
					bargeDecision = interrupt.noteClose(text, bufferedBytes);
					if (bargeDecision === "confirm" && interrupt.heardNote !== "") submitText = `${interrupt.heardNote}\n${text}`;
				}
				const retainedNote = retainedHeardNotes.get(String(chatId)) ?? "";
				if (submitText === text && retainedNote !== "" && text.trim() !== "") submitText = `${retainedNote}\n${text}`; // a retained note prefixes that chat's next spoken submit
				deps.send({ type: "transcript.final", turnId, chatId, text });
				deps.send({ type: "turn.closed", turnId, chatId });
				const rec = timing.take(turnId);
				if (rec !== undefined) log(timing.formatLine(rec));
				if (chatId !== null && text.trim() !== "" && deps.submitSpoken !== undefined && bargeDecision !== "cancel") {
					if (pendingStop !== undefined) await pendingStop; // stop-mode confirm: end the old run before this submit lands (steering into the live run would keep speaking it)
					try {
						if (!sessionClosed) { await deps.submitSpoken(chatId, submitText); retainedHeardNotes.delete(String(chatId)); }
					} catch (error) {
						log(`voice submitSpoken failed turn=${turnId}: ${deps.publicError(error)}`);
					}
				}
			}
		} catch (error) {
			if (!sessionClosed && turnId === latestTurnId) {
				if (interrupt?.isBargeTurn(turnId)) interrupt.noteClose("", bufferedBytes); // empty close: cancel before turn.closed
				sendError(error instanceof VoiceError ? error.message : deps.publicError(error), { turnId, chatId });
				deps.send({ type: "turn.closed", turnId, chatId });
				const rec = timing.take(turnId);
				if (rec !== undefined) log(timing.formatLine(rec));
			}
		} finally {
			if (finishingTranscriber === tr) finishingTranscriber = undefined;
			tr.dispose();
			interrupt?.clearForTurn(turnId);
			closingTurn = false;
			if (pendingClose !== undefined && !sessionClosed) {
				const next = pendingClose;
				pendingClose = undefined;
				void closeTurn(next);
			}
		}
	};

	const beginBuffer = (turnId: number, chatId: VoiceChatId): void => {
		if (bufferTurnId === turnId && bufferTranscriber !== undefined) {
			bufferChatId = chatId; // adopt the chat from turn.start, keep buffered audio
			return;
		}
		disposeBuffer();
		const turnClient = deps.getTurnClient?.();
		if (turnClient === undefined) return; // no turn deps wired: stub behaviour (D4)
		const voice = deps.getVoiceClient();
		const tr = new TurnTranscriber({
			transcribe: (wav, signal) => voice.transcribe(wav, "audio/wav", "en", signal),
			onPartial: (text, coveredBytes) => {
				// Read bufferChatId live: a binary-first buffer adopts its chat from a later turn.start.
				if (bufferTurnId === turnId && turnId === latestTurnId) deps.send({ type: "transcript.partial", turnId, chatId: bufferChatId, text });
				if (interrupt?.isBargeTurn(turnId)) interrupt.notePartial(text, coveredBytes);
			},
		});
		bufferTranscriber = tr;
		bufferController = new TurnEndController({
			check: (pcm) => turnClient.check(pcm),
			fallbackMs: deps.turnFallbackSilenceMs ?? 3000,
			onClose: (reason) => { void closeTurn(reason); },
		});
		bufferTurnId = turnId;
		bufferChatId = chatId;
	};

	const appendBinary = (frame: VoiceBinaryFrame): void => {
		if (frame.kind !== 1) return;
		if (bufferTurnId !== frame.turnId) {
			if (bufferTranscriber !== undefined) return; // another turn's buffer is still open
			beginBuffer(frame.turnId, activeChatSet ? activeChatId : null);
			if (bufferTranscriber === undefined) return;
		}
		if (bufferTranscriber === undefined || bufferController === undefined) return;
		bufferController.noteFrames();
		if (pendingClose === "silence") pendingClose = undefined; // speech resumed: a queued silence close is stale
		if (bufferTranscriber.append(frame.payload)) void closeTurn("cap");
		if (interrupt?.isBargeTurn(frame.turnId)) interrupt.noteSpeech(bufferTranscriber.bufferedBytes);
	};

	// Stale/other-chat gate for JSON messages: an older turn is dropped, a newer turn
	// supersedes (aborts in-flight speech work), and within the latest turn a message
	// naming another chat is dropped.
	const fresh = (turnId: number, chatId: VoiceChatId, beginTiming = true): boolean => {
		if (turnId < latestTurnId) return false;
		if (turnId > latestTurnId) {
			// The previous turn was abandoned without turn.closed: evict its
			// timing record instead of leaking it for the socket's lifetime.
			timing.take(latestTurnId);
			latestTurnId = turnId;
			activeChatId = chatId;
			activeChatSet = true;
			supersedeAbort(turnId);
			disposeBuffer(); // superseded turn: drop its buffered audio silently
		} else if (activeChatSet && chatId !== activeChatId) {
			return false;
		} else {
			activeChatId = chatId;
			activeChatSet = true;
		}
		if (beginTiming) timing.begin(turnId, chatId);
		return true;
	};

	const freshTurnOnly = (turnId: number): boolean => {
		if (turnId < latestTurnId) return false;
		if (turnId > latestTurnId) {
			timing.take(latestTurnId); // evict the abandoned previous turn (see fresh)
			latestTurnId = turnId;
			activeChatSet = false;
			supersedeAbort(turnId);
			disposeBuffer(); // superseded turn: drop its buffered audio silently
		}
		return true;
	};

	const runStt = async (turnId: number, chatId: VoiceChatId, requestId: string | undefined, audio: unknown, mime: unknown): Promise<void> => {
		const ids = { turnId, chatId, ...(requestId !== undefined ? { requestId } : {}) };
		if (typeof audio !== "string" || !audio) return sendError("No recording was sent.", ids);
		// Base64 grows the clip by a third, so a string longer than this cannot be under the byte limit.
		if (audio.length > Math.ceil((MAX_AUDIO_BYTES * 4) / 3) + 4) return sendError("The recording is too large.", ids);
		abortStt();
		const rec: Inflight = { turnId, chatId, requestId, controller: new AbortController() };
		stt = rec;
		timing.mark(turnId, chatId, "speechEnd", now());
		let text: string;
		try {
			text = await deps.getVoiceClient().transcribe(Buffer.from(audio, "base64"), typeof mime === "string" ? mime.slice(0, 100) : "", "en", rec.controller.signal);
		} catch (error) {
			if (stt !== rec || rec.controller.signal.aborted || isAbortError(error)) {
				// Superseded: silent. Also clear a slot this request still owns
				// (a spontaneous AbortError with no abort() called on us).
				if (stt === rec) stt = undefined;
				return;
			}
			stt = undefined;
			sendError(error instanceof VoiceError ? error.message : deps.publicError(error), ids);
			return;
		}
		if (stt !== rec) return; // superseded while in flight: silent
		stt = undefined;
		timing.mark(turnId, chatId, "transcriptReady", now());
		deps.send({ type: "voice-text", turnId, chatId, ...(requestId !== undefined ? { requestId } : {}), text });
	};

	const runTts = async (turnId: number, chatId: VoiceChatId, requestId: string | undefined, textValue: unknown): Promise<void> => {
		const ids = { turnId, chatId, ...(requestId !== undefined ? { requestId } : {}) };
		if (typeof textValue !== "string") return sendError("Nothing to read.", ids);
		abortTts();
		const rec: Inflight = { turnId, chatId, requestId, controller: new AbortController() };
		tts = rec;
		let wav: Buffer;
		try {
			wav = await deps.getVoiceClient().speak(textValue, rec.controller.signal);
		} catch (error) {
			if (tts !== rec || rec.controller.signal.aborted || isAbortError(error)) {
				if (tts === rec) tts = undefined;
				return;
			}
			tts = undefined;
			sendError(error instanceof VoiceError ? error.message : deps.publicError(error), ids);
			return;
		}
		if (tts !== rec) return; // superseded while in flight: silent
		tts = undefined;
		timing.mark(turnId, chatId, "firstTtsAudioByte", now());
		deps.send({ type: "voice-audio", turnId, chatId, ...(requestId !== undefined ? { requestId } : {}), audio: wav.toString("base64"), mime: "audio/wav" });
	};

	const handleMessage = async (data: unknown, isBinary: boolean): Promise<void> => {
		if (isBinary) {
			const frame = parseVoiceBinaryFrame(data);
			if (frame === null) return;
			if (!freshTurnOnly(frame.turnId)) return;
			appendBinary(frame);
			return;
		}
		let parsed: unknown;
		try {
			parsed = JSON.parse(typeof data === "string" ? data : String(data)) as unknown;
		} catch {
			sendError("bad json", {});
			return;
		}
		if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed) || typeof (parsed as { type?: unknown }).type !== "string") {
			sendError("unknown message", {});
			return;
		}
		const msg = parsed as unknown as Record<string, unknown> & { type: string };
		const requestId = validRequestId(msg.requestId);
		const isSpeech = msg.type === "voice.stt" || msg.type === "voice.tts";
		if (!isSpeech && !CONTROL_TYPES.has(msg.type)) {
			sendError("unknown message", { requestId });
			return;
		}
		const turnId = parseTurnId(msg.turnId);
		const chatId = parseChatId(msg.chatId);
		if (turnId === undefined || chatId === undefined) {
			if (isSpeech) sendError("Bad voice message.", { ...(requestId !== undefined ? { requestId } : {}) });
			return;
		}
		// B2: playback.resumed names the OLD turn, which fresh() would drop as stale
		// once the barge turn is latest — settle the pending window before the gate.
		if (msg.type === "playback.resumed") {
			const pendingInfo = interrupt?.phase === "pending" ? interrupt.info : undefined;
			if (pendingInfo?.oldTurnId === turnId && pendingInfo?.chatId === chatId) {
				interrupt?.noteResumed(turnId);
				return;
			}
		}
		// turn.closed must not begin a fresh timing record: take() would then return the
		// empty record and log a second line for a repeated close.
		if (!fresh(turnId, chatId, msg.type !== "turn.closed")) return; // older turn or another chat: drop
		const ids = { turnId, chatId, ...(requestId !== undefined ? { requestId } : {}) };
		switch (msg.type as VoiceClientMessage["type"]) {
			case "reply.start": {
				// S1a: the client asks for the streamed spoken reply of this turn. A socket
				// with no speaker attached keeps the stub (bookkeeping only, above).
				abortReply();
				if (deps.startReply !== undefined && deps.sendAudio !== undefined) {
					const startReply = deps.startReply;
					const rec: Inflight = { turnId, chatId, controller: new AbortController() };
					reply = rec;
					const sendAudio = (frame: Buffer): void => {
						if (reply !== rec || rec.controller.signal.aborted) return;
						timing.mark(turnId, chatId, "firstTtsAudioByte", now());
						deps.sendAudio?.(frame);
					};
					const startReplyNow = (): void => {
						if (reply !== rec || rec.controller.signal.aborted) return;
						void startReply({ turnId, chatId, signal: rec.controller.signal, send: deps.send, sendAudio })
						.catch((error: unknown) => {
							if (reply === rec && !rec.controller.signal.aborted && !isAbortError(error)) {
								reply = undefined;
								sendError(error instanceof VoiceError ? error.message : deps.publicError(error), { turnId, chatId });
							}
						})
						.then(() => { if (reply === rec) reply = undefined; });
					};
					if (pendingStop !== undefined) {
						// A confirmed barge-in's new speaker must not attach while the old run is
						// still stopping: its watch would speak the previous generation.
						const stop = pendingStop;
						void stop.then(() => { if (pendingStop === stop) pendingStop = undefined; startReplyNow(); });
					} else {
						startReplyNow();
					}
				}
				return;
			}
			case "turn.start":
				beginBuffer(turnId, chatId);
				return;
			case "playback.paused": {
				// B2: opens the decision window for the OLD reply turn (playedSamples is
				// the client's page-local played count at pause time, when sent).
				interrupt?.begin(turnId, chatId, typeof msg.playedSamples === "number" ? msg.playedSamples : undefined);
				return;
			}
			case "playback.resumed":
				interrupt?.noteResumed(turnId); // client already resumed: settle silently, never resend
				return;
			case "transcript.partial":
			case "reply.end":
			case "interrupt.cancel":
				return; // stubs: turn bookkeeping only (fresh/begin above)
			case "turn.end": {
				const reason = String(msg.reason);
				// B2: a manual end of the tentative barge turn must not abort the reply
				// before the decision in closeTurn (confirm aborts there; cancel resumes).
				if (reason === "manual" && !interrupt?.isBargeTurn(turnId)) abortBoth();
				if (bufferTurnId === turnId && bufferTranscriber !== undefined && bufferController !== undefined) {
					if (reason === "silence") void bufferController.handleSilence(bufferTranscriber.tail(256000));
					else if (reason === "model" || reason === "manual" || reason === "cap") void closeTurn(reason);
				}
				return;
			}
			case "turn.closed": {
				const rec = timing.take(turnId);
				if (rec !== undefined) log(timing.formatLine(rec));
				return;
			}
			case "transcript.final":
				timing.mark(turnId, chatId, "transcriptReady", now());
				return;
			case "reply.text-played":
				timing.mark(turnId, chatId, "firstSoundPlayed", now());
				return;
			case "interrupt.confirm":
				abortBoth();
				return;
			case "timing":
				timing.recordMarks(turnId, chatId, (typeof msg.marks === "object" && msg.marks !== null ? msg.marks : {}) as VoiceTimingMarks);
				return;
			case "voice.stt":
				await runStt(turnId, chatId, requestId, msg.audio, msg.mime);
				return;
			case "voice.tts":
				await runTts(turnId, chatId, requestId, msg.text);
				return;
			default:
				sendError("unknown message", ids);
				return;
		}
	};

	return {
		handleMessage,
		close: () => { sessionClosed = true; abortBoth(); disposeBuffer(); interrupt?.dispose(); },
	};
}

export function attachVoiceSocket(wss: WebSocketServer, deps: Omit<VoiceSocketDeps, "send"> & { pingMs: number }): void {
	wss.on("connection", (socket: WebSocket) => {
		const session = createVoiceSocketSession({
			getVoiceClient: deps.getVoiceClient,
			publicError: deps.publicError,
			now: deps.now,
			log: deps.log,
			startReply: deps.startReply,
			sendAudio: deps.startReply !== undefined || deps.sendAudio !== undefined
				? (frame) => { if (socket.readyState === socket.OPEN) socket.send(frame); }
				: undefined,
			getTurnClient: deps.getTurnClient,
			turnFallbackSilenceMs: deps.turnFallbackSilenceMs,
			submitSpoken: deps.submitSpoken,
			interruptMode: deps.interruptMode,
			stopRun: deps.stopRun,
			getReplyTimeline: deps.getReplyTimeline,
			interruptTimeoutMs: deps.interruptTimeoutMs,
			send: (msg) => {
				if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(msg));
			},
		});
		// Unlike the main socket there is deliberately no serial queue here: a slow
		// STT/TTS must not delay control frames (Stop/interrupt) on this socket.
		socket.on("message", (data, isBinary) => {
			void session.handleMessage(data, isBinary).catch(() => {});
		});
		// Keepalive: same 25s-style ping/alive/terminate pattern as the main socket.
		let alive = true;
		socket.on("pong", () => (alive = true));
		const heartbeat = setInterval(() => {
			if (!alive) return socket.terminate();
			alive = false;
			if (socket.readyState === socket.OPEN) socket.ping();
		}, deps.pingMs);
		socket.on("close", () => {
			clearInterval(heartbeat);
			session.close();
		});
		socket.on("error", () => {});
	});
}
