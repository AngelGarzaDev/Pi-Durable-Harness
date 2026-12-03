// Voice via an audio.cpp server (speech to text and text to speech). Only the app container calls it; the runner never
// sees audio. Nothing is written to disk. Empty baseUrl = voice is off and every call throws VoiceError.

export class VoiceError extends Error {}

export interface VoiceOptions {
	baseUrl: string;
	sttModel: string;
	ttsModel: string;
	timeoutMs?: number;
	fetchImpl?: typeof fetch;
}

// Limits: browser clips are short; a reply is read aloud only up to this length.
export const MAX_AUDIO_BYTES = 10 * 1024 * 1024;
export const MAX_SPEECH_CHARS = 4000;

export class VoiceClient {
	private readonly base: string;
	private readonly timeoutMs: number;
	private readonly doFetch: typeof fetch;

	constructor(private readonly opts: VoiceOptions) {
		this.base = opts.baseUrl.replace(/\/+$/, "");
		this.timeoutMs = opts.timeoutMs ?? 120_000;
		this.doFetch = opts.fetchImpl ?? fetch;
	}

	get available(): boolean {
		return this.base !== "";
	}

	// Returns the recognised text. mime is the browser clip type (for example audio/webm); the server takes the file as-is.
	async transcribe(audio: Buffer, mime: string, language = "en"): Promise<string> {
		this.requireOn();
		if (audio.length === 0) throw new VoiceError("The recording is empty.");
		if (audio.length > MAX_AUDIO_BYTES) throw new VoiceError("The recording is too large.");
		const form = new FormData();
		form.append("model", this.opts.sttModel);
		form.append("language", language);
		form.append("file", new Blob([new Uint8Array(audio)], { type: mime || "application/octet-stream" }), "clip");
		const res = await this.call("/v1/audio/transcriptions", { method: "POST", body: form });
		const body = (await res.json()) as { text?: unknown };
		if (typeof body.text !== "string") throw new VoiceError("Speech server returned no text.");
		return body.text.trim();
	}

	// Returns a WAV file (24 kHz mono from chatterbox-turbo).
	async speak(text: string): Promise<Buffer> {
		this.requireOn();
		const input = text.trim();
		if (!input) throw new VoiceError("Nothing to read.");
		if (input.length > MAX_SPEECH_CHARS) throw new VoiceError("That reply is too long to read aloud.");
		const res = await this.call("/v1/audio/speech", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ model: this.opts.ttsModel, input, language: "en", seed: 1, options: {} }),
		});
		const wav = Buffer.from(await res.arrayBuffer());
		if (wav.length === 0) throw new VoiceError("Speech server returned no audio.");
		return wav;
	}

	private requireOn(): void {
		if (!this.available) throw new VoiceError("Voice is not set up (AUDIO_URL is empty).");
	}

	private async call(path: string, init: RequestInit): Promise<Response> {
		const signal = AbortSignal.timeout(this.timeoutMs);
		let res: Response;
		try {
			res = await this.doFetch(this.base + path, { ...init, signal });
		} catch {
			throw new VoiceError("The speech server could not be reached.");
		}
		if (!res.ok) throw new VoiceError(`The speech server answered ${res.status}.`);
		return res;
	}
}
