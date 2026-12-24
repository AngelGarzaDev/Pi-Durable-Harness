// Voice via audio.cpp servers (speech to text and text to speech, possibly two different servers). Only the app
// container calls them; the runner never sees audio. Nothing is written to disk. An empty base for a service
// means that service is off and its calls throw VoiceError.

import { isTurboTtsModel } from "./audio-settings.js";

export class VoiceError extends Error {}

export interface VoiceOptions {
	ttsBaseUrl: string;
	sttBaseUrl: string;
	sttModel: string;
	ttsModel: string;
	ttsVoice?: string;
	timeoutMs?: number;
	fetchImpl?: typeof fetch;
}

// Limits: browser clips are short; a reply is read aloud only up to this length.
export const MAX_AUDIO_BYTES = 10 * 1024 * 1024;
export const MAX_SPEECH_CHARS = 4000;
// 4000 chars is about 225s of audio at RTF 1.0, so 360s leaves margin for a slower generation.
export const DEFAULT_TIMEOUT_MS = 360_000;
// STT clips are short, so transcription gets its own shorter timeout; TTS keeps this.timeoutMs above.
export const STT_TIMEOUT_MS = 120_000;
// Enrolling a voice sample is one small upload, so it gets a short timeout of its own.
export const VOICE_ENROLL_TIMEOUT_MS = 60_000;

// An external (caller) abort gets a distinct AbortError so the voice socket can drop a
// superseded request silently instead of reporting it as unreachable/timed out (PLAN V0-2).
function makeExternalAbortError(): Error {
	const e = new Error("The speech request was cancelled.");
	e.name = "AbortError";
	return e;
}

// A TimeoutError from fetch or from reading the body gets its own message instead of a generic failure.
function rethrowTimeout(e: unknown): void {
	if (e && typeof e === "object" && (e as { name?: unknown }).name === "TimeoutError") {
		throw new VoiceError("The speech server took too long to respond.");
	}
}

// Upstream error text becomes a user-facing message: no markup, control chars or runaway length.
function sanitizeErrorDetail(text: string): string {
	return text
		.replace(/<[^>]*>/g, " ")
		.replace(/[\u0000-\u001f\u007f]/g, " ")
		.replace(/[<>]/g, "")
		.replace(/\s+/g, " ")
		.trim()
		.slice(0, 200)
		.trimEnd();
}

const concatUint8 = (parts: Uint8Array[]): Uint8Array => {
	let len = 0;
	for (const p of parts) len += p.length;
	const out = new Uint8Array(len);
	let off = 0;
	for (const p of parts) {
		out.set(p, off);
		off += p.length;
	}
	return out;
};

function asciiAt(bytes: Uint8Array, from: number, to: number): string {
	let s = "";
	for (let i = from; i < to; i++) s += String.fromCharCode(bytes[i]);
	return s;
}

function isWaveBytes(bytes: Uint8Array): boolean {
	return bytes.length >= 12 && asciiAt(bytes, 0, 4) === "RIFF" && asciiAt(bytes, 8, 12) === "WAVE";
}

// Extracts the PCM from a WAV body by walking RIFF chunks properly (honoring the pad
// byte after odd-sized chunks) instead of assuming a fixed 44-byte header. The fmt
// chunk must describe 24 kHz mono 16-bit PCM (WAVE_FORMAT_EXTENSIBLE with a PCM
// subformat also accepted); anything else is a VoiceError.
export function parseWavPcm(bytes: Uint8Array): Uint8Array {
	if (!isWaveBytes(bytes)) throw new VoiceError("The speech server returned something that is not audio.");
	const u16 = (o: number): number => bytes[o] | (bytes[o + 1] << 8);
	const u32 = (o: number): number => (bytes[o] | (bytes[o + 1] << 8) | (bytes[o + 2] << 16) | (bytes[o + 3] << 24)) >>> 0;
	let fmt: { format: number; channels: number; sampleRate: number; bits: number } | null = null;
	let dataStart = -1;
	let dataEnd = -1;
	let off = 12;
	while (off + 8 <= bytes.length) {
		const id = asciiAt(bytes, off, off + 4);
		const size = u32(off + 4);
		const start = off + 8;
		const end = Math.min(start + size, bytes.length);
		if (id === "fmt " && size >= 16 && end - start >= 16) {
			let format = u16(start);
			if (format === 0xfffe && size >= 40 && end - start >= 26 && u16(start + 24) === 1) format = 1; // extensible wrapping PCM
			fmt = { format, channels: u16(start + 2), sampleRate: u32(start + 4), bits: u16(start + 14) };
		} else if (id === "data") {
			dataStart = start;
			dataEnd = end;
			if (fmt !== null) break;
		}
		const next = start + size + (size % 2);
		if (next <= off) break;
		off = next;
	}
	if (fmt === null || dataStart < 0) throw new VoiceError("The speech server returned something that is not audio.");
	if (fmt.format !== 1 || fmt.channels !== 1 || fmt.sampleRate !== 24000 || fmt.bits !== 16) {
		throw new VoiceError("The speech server returned audio in an unexpected format.");
	}
	const evenEnd = dataStart + Math.floor((dataEnd - dataStart) / 2) * 2;
	return bytes.slice(dataStart, evenEnd);
}

export class VoiceClient {
	private readonly ttsBase: string;
	private readonly sttBase: string;
	private readonly timeoutMs: number;
	private readonly doFetch: typeof fetch;

	constructor(private readonly opts: VoiceOptions) {
		this.ttsBase = opts.ttsBaseUrl.replace(/\/+$/, "");
		this.sttBase = opts.sttBaseUrl.replace(/\/+$/, "");
		this.timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
		this.doFetch = opts.fetchImpl ?? fetch;
	}

	get ttsAvailable(): boolean {
		return this.ttsBase !== "";
	}

	get sttAvailable(): boolean {
		return this.sttBase !== "";
	}

	get available(): boolean {
		return this.ttsAvailable || this.sttAvailable;
	}

	// Returns the recognised text. mime is the browser clip type (for example audio/webm); the server takes the file as-is.
	async transcribe(audio: Buffer, mime: string, language = "en", signal?: AbortSignal): Promise<string> {
		this.requireSttOn();
		if (audio.length === 0) throw new VoiceError("The recording is empty.");
		if (audio.length > MAX_AUDIO_BYTES) throw new VoiceError("The recording is too large.");
		const form = new FormData();
		form.append("model", this.opts.sttModel);
		form.append("language", language);
		form.append("file", new Blob([new Uint8Array(audio)], { type: mime || "application/octet-stream" }), "clip");
		const res = await this.call(this.sttBase, "/v1/audio/transcriptions", { method: "POST", body: form }, STT_TIMEOUT_MS, signal);
		let body: { text?: unknown };
		try {
			body = (await res.json()) as { text?: unknown };
		} catch (e) {
			if (signal?.aborted) throw makeExternalAbortError();
			rethrowTimeout(e);
			throw e;
		}
		if (typeof body.text !== "string") throw new VoiceError("Speech server returned no text.");
		return body.text.trim();
	}

	// The cloned voice to name in speech requests: the enrolled voice, but never for the default
	// turbo model, whose server rejects a voice field outright (see tests/voice.test.ts).
	private speechVoice(): string | undefined {
		const voice = this.opts.ttsVoice?.trim();
		if (!voice || isTurboTtsModel(this.opts.ttsModel)) return undefined;
		return voice;
	}

	// Enrols a voice sample under the configured voice name (the bundled original-Chatterbox sidecar
	// stores it as a named voice). Best-effort by policy: callers keep the sample and retry later.
	async enrollVoice(sample: Uint8Array, fileName: string, mime?: string): Promise<void> {
		this.requireTtsOn();
		if (sample.length === 0) throw new VoiceError("The voice sample is empty.");
		if (sample.length > MAX_AUDIO_BYTES) throw new VoiceError("The voice sample is too large.");
		const form = new FormData();
		form.append("name", this.opts.ttsVoice?.trim() || "default");
		form.append("file", new Blob([new Uint8Array(sample)], { type: mime || "application/octet-stream" }), fileName || "voice-sample.wav");
		await this.call(this.ttsBase, "/voices", { method: "POST", body: form }, VOICE_ENROLL_TIMEOUT_MS);
	}

	async deregisterVoice(): Promise<void> {
		this.requireTtsOn();
		const name = this.opts.ttsVoice?.trim() || "default";
		await this.call(this.ttsBase, `/voices/${encodeURIComponent(name)}`, { method: "DELETE" }, VOICE_ENROLL_TIMEOUT_MS);
	}

	// Returns a WAV file (24 kHz mono from chatterbox-turbo).
	async speak(text: string, signal?: AbortSignal): Promise<Buffer> {
		this.requireTtsOn();
		const input = text.trim();
		if (!input) throw new VoiceError("Nothing to read.");
		if (input.length > MAX_SPEECH_CHARS) throw new VoiceError("That reply is too long to read aloud.");
		const res = await this.call(this.ttsBase, "/v1/audio/speech", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ model: this.opts.ttsModel, ...(this.speechVoice() ? { voice: this.speechVoice() } : {}), input, language: "en", seed: 1, options: {} }),
		}, this.timeoutMs, signal);
		let wav: Buffer;
		try {
			wav = Buffer.from(await res.arrayBuffer());
		} catch (e) {
			if (signal?.aborted) throw makeExternalAbortError();
			rethrowTimeout(e);
			throw e;
		}
		if (wav.length === 0) throw new VoiceError("Speech server returned no audio.");
		if (wav.length < 12 || wav.toString("ascii", 0, 4) !== "RIFF" || wav.toString("ascii", 8, 12) !== "WAVE") {
			throw new VoiceError("The speech server returned something that is not audio.");
		}
		return wav;
	}

	// Streams one phrase as 24 kHz mono 16-bit PCM (PLAN S1a): asks the speech server
	// for raw PCM (response_format pcm, stream true). When the server answers PCM the
	// chunks are forwarded to onPcm as they arrive; when it answers WAV instead, the
	// body is buffered and the PCM comes out of the data chunk (see parseWavPcm).
	// The first bytes decide which path: RIFF/WAVE goes the WAV route, anything else
	// is forwarded as PCM. Returns the number of samples forwarded.
	async speakStream(text: string, onPcm: (pcm: Uint8Array) => void, signal?: AbortSignal): Promise<{ samples: number }> {
		this.requireTtsOn();
		const input = text.trim();
		if (!input) throw new VoiceError("Nothing to read.");
		if (input.length > MAX_SPEECH_CHARS) throw new VoiceError("That reply is too long to read aloud.");
		const res = await this.call(this.ttsBase, "/v1/audio/speech", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ model: this.opts.ttsModel, ...(this.speechVoice() ? { voice: this.speechVoice() } : {}), input, language: "en", seed: 1, options: {}, response_format: "pcm", stream: true }),
		}, this.timeoutMs, signal);
		let totalBytes = 0;
		const emit = (chunk: Uint8Array): void => {
			if (chunk.length === 0) return;
			totalBytes += chunk.length;
			onPcm(chunk);
		};
		let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
		const cancelReader = (): void => { void reader?.cancel().catch(() => {}); };
		const readTimeout = AbortSignal.timeout(this.timeoutMs);
		try {
			reader = res.body?.getReader();
			signal?.addEventListener("abort", cancelReader, { once: true });
			readTimeout.addEventListener("abort", cancelReader, { once: true });
			if (reader === undefined || reader === null) {
				const buf = new Uint8Array(await res.arrayBuffer());
				if (buf.length === 0) throw new VoiceError("Speech server returned no audio.");
				emit(isWaveBytes(buf) ? parseWavPcm(buf) : buf);
			} else {
				const wavChunks: Uint8Array[] = [];
				let head: Uint8Array[] = [];
				let headBytes = 0;
				let mode: "decide" | "pcm" | "wav" = "decide";
				for (;;) {
					const { done, value } = await reader.read();
					if (done) break;
					if (value === undefined || value.length === 0) continue;
					if (mode === "pcm") {
						emit(value);
					} else if (mode === "wav") {
						wavChunks.push(value);
					} else {
						head.push(value);
						headBytes += value.length;
						if (headBytes >= 12) {
							const joined = concatUint8(head);
							if (isWaveBytes(joined)) {
								mode = "wav";
								wavChunks.push(joined);
							} else {
								mode = "pcm";
								emit(joined);
							}
							head = [];
						}
					}
				}
				if (signal?.aborted) throw makeExternalAbortError();
				if (readTimeout.aborted) {
					rethrowTimeout(readTimeout.reason);
					throw new VoiceError("The speech server took too long to respond.");
				}
				if (mode === "wav") {
					const buf = concatUint8(wavChunks);
					if (buf.length === 0) throw new VoiceError("Speech server returned no audio.");
					emit(parseWavPcm(buf));
				} else if (mode === "decide") {
					const buf = concatUint8(head);
					if (buf.length === 0) throw new VoiceError("Speech server returned no audio.");
					emit(isWaveBytes(buf) ? parseWavPcm(buf) : buf);
				}
			}
		} catch (e) {
			signal?.removeEventListener("abort", cancelReader);
			readTimeout.removeEventListener("abort", cancelReader);
			void reader?.cancel().catch(() => {});
			if (signal?.aborted) throw makeExternalAbortError();
			rethrowTimeout(e);
			throw e;
		}
		signal?.removeEventListener("abort", cancelReader);
		readTimeout.removeEventListener("abort", cancelReader);
		if (totalBytes === 0) throw new VoiceError("Speech server returned no audio.");
		return { samples: Math.floor(totalBytes / 2) };
	}

	private requireTtsOn(): void {
		if (!this.ttsAvailable) throw new VoiceError("Text-to-speech is not set up (the TTS voice server address is empty).");
	}

	private requireSttOn(): void {
		if (!this.sttAvailable) throw new VoiceError("Speech-to-text is not set up (the STT voice server address is empty).");
	}

	private async call(base: string, path: string, init: RequestInit, timeoutMs = this.timeoutMs, external?: AbortSignal): Promise<Response> {
		const timeoutSignal = AbortSignal.timeout(timeoutMs);
		let signal: AbortSignal = timeoutSignal;
		const removeLinks: Array<() => void> = [];
		if (external) {
			if (external.aborted) throw makeExternalAbortError();
			// Combine timeout + caller abort: either one aborts the combined signal, and the
			// timeout reason (a TimeoutError) is preserved so rethrowTimeout still maps it.
			const controller = new AbortController();
			const link = (src: AbortSignal): void => {
				if (src.aborted) controller.abort(src.reason);
				else {
					const onAbort = (): void => controller.abort(src.reason);
					src.addEventListener("abort", onAbort, { once: true });
					removeLinks.push(() => src.removeEventListener("abort", onAbort));
				}
			};
			link(timeoutSignal);
			link(external);
			signal = controller.signal;
		}
		try {
			let res: Response;
			try {
				res = await this.doFetch(base + path, { ...init, signal });
			} catch (e) {
				if (external?.aborted) throw makeExternalAbortError();
				rethrowTimeout(e);
				throw new VoiceError("The speech server could not be reached.");
			}
			if (external?.aborted) throw makeExternalAbortError();
			if (!res.ok) {
				let raw = "";
				try {
					raw = (await res.text()).slice(0, 8192);
				} catch (e) {
					// An abort/timeout landing while reading an error body is not a
					// 200-with-no-detail: map it like every other abort path above.
					if (external?.aborted) throw makeExternalAbortError();
					rethrowTimeout(e);
					raw = "";
				}
				let detail: unknown = "";
				try {
					const parsed: unknown = JSON.parse(raw);
					if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
						const body = parsed as { error?: unknown; message?: unknown; detail?: unknown };
						const errorMessage =
							body.error && typeof body.error === "object" && !Array.isArray(body.error)
								? (body.error as { message?: unknown }).message
								: undefined;
						const candidates: unknown[] = [typeof body.error === "string" ? body.error : undefined, errorMessage, body.message, body.detail];
						detail = candidates.find((c): c is string => typeof c === "string" && c !== "") ?? "";
					}
				} catch {
					// Not JSON: the raw (bounded) body text below is the detail.
					detail = raw;
				}
				const clean = typeof detail === "string" ? sanitizeErrorDetail(detail) : "";
				if (clean) throw new VoiceError(`The speech server answered ${res.status}: ${clean}`);
				throw new VoiceError(`The speech server answered ${res.status}.`);
			}
			return res;
		} finally {
			for (const remove of removeLinks) remove();
		}
	}
}
