// Voice via audio.cpp servers (speech to text and text to speech, possibly two different servers). Only the app
// container calls them; the runner never sees audio. Nothing is written to disk. An empty base for a service
// means that service is off and its calls throw VoiceError.

export class VoiceError extends Error {}

export interface VoiceOptions {
	ttsBaseUrl: string;
	sttBaseUrl: string;
	sttModel: string;
	ttsModel: string;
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

	// Returns a WAV file (24 kHz mono from chatterbox-turbo).
	async speak(text: string, signal?: AbortSignal): Promise<Buffer> {
		this.requireTtsOn();
		const input = text.trim();
		if (!input) throw new VoiceError("Nothing to read.");
		if (input.length > MAX_SPEECH_CHARS) throw new VoiceError("That reply is too long to read aloud.");
		const res = await this.call(this.ttsBase, "/v1/audio/speech", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ model: this.opts.ttsModel, input, language: "en", seed: 1, options: {} }),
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
