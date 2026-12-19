// Early transcripts for one voice turn (Card T1a). Buffers raw PCM16 LE mono
// frames (16 kHz mic up) for the current turn, capped at 60 s. Every 2 s of
// newly buffered audio it asks STT for a partial transcript (at most one
// request in flight); on finish it reuses the last partial when that partial
// already covered every buffered byte, otherwise it transcribes once more.

export const TURN_SAMPLE_RATE = 16000;
export const TURN_MAX_SECONDS = 60;
export const TURN_MAX_BYTES = TURN_MAX_SECONDS * TURN_SAMPLE_RATE * 2;
export const PARTIAL_INTERVAL_BYTES = 2 * TURN_SAMPLE_RATE * 2;

export type TranscribeFn = (wav: Buffer, signal: AbortSignal) => Promise<string>;

export function wavWrapPcm16(pcm: Buffer, sampleRate: number = TURN_SAMPLE_RATE): Buffer {
	const header = Buffer.alloc(44);
	header.write("RIFF", 0, "ascii");
	header.writeUInt32LE(36 + pcm.length, 4);
	header.write("WAVE", 8, "ascii");
	header.write("fmt ", 12, "ascii");
	header.writeUInt32LE(16, 16);
	header.writeUInt16LE(1, 20); // PCM
	header.writeUInt16LE(1, 22); // mono
	header.writeUInt32LE(sampleRate, 24);
	header.writeUInt32LE(sampleRate * 2, 28);
	header.writeUInt16LE(2, 32); // block align
	header.writeUInt16LE(16, 34); // bits per sample
	header.write("data", 36, "ascii");
	header.writeUInt32LE(pcm.length, 40);
	return Buffer.concat([header, pcm]);
}

export interface TurnTranscriberDeps {
	transcribe: TranscribeFn;
	onPartial?: (text: string, coveredBytes: number) => void;
}

export class TurnTranscriber {
	readonly #transcribe: TranscribeFn;
	readonly #onPartial?: (text: string, coveredBytes: number) => void;
	#chunks: Buffer[] = [];
	#bytes = 0;
	#capped = false;
	#partialText = "";
	#partialBytes = 0;
	#tickBaseBytes = 0;
	#inflight: AbortController | null = null;
	#inflightPromise: Promise<void> | null = null;
	#inflightCovered = 0;
	#disposed = false;
	#finishPromise: Promise<string> | null = null;

	constructor(deps: TurnTranscriberDeps) {
		this.#transcribe = deps.transcribe;
		this.#onPartial = deps.onPartial;
	}

	get bufferedBytes(): number {
		return this.#bytes;
	}

	get atCap(): boolean {
		return this.#capped;
	}

	append(pcm: Buffer): boolean {
		if (this.#disposed || this.#finishPromise || pcm.length === 0) return false;
		const room = TURN_MAX_BYTES - this.#bytes;
		if (room <= 0) return false;
		const take = pcm.length > room ? pcm.subarray(0, room) : pcm;
		this.#chunks.push(Buffer.from(take));
		this.#bytes += take.length;
		const newlyCapped = !this.#capped && this.#bytes >= TURN_MAX_BYTES;
		if (this.#bytes >= TURN_MAX_BYTES) this.#capped = true;
		this.#maybeTick();
		return newlyCapped;
	}

	snapshot(): Buffer {
		return Buffer.concat(this.#chunks, this.#bytes);
	}

	tail(maxBytes: number): Buffer {
		const all = this.snapshot();
		return all.length > maxBytes ? Buffer.from(all.subarray(all.length - maxBytes)) : all;
	}

	finish(): Promise<string> {
		if (!this.#finishPromise) this.#finishPromise = this.#finish();
		return this.#finishPromise;
	}

	dispose(): void {
		this.#disposed = true;
		this.#inflight?.abort();
		this.#inflight = null;
		this.#inflightPromise = null;
		this.#inflightCovered = 0;
		this.#chunks = [];
		this.#bytes = 0;
		this.#capped = false;
		this.#partialText = "";
		this.#partialBytes = 0;
		this.#tickBaseBytes = 0;
	}

	#maybeTick(): void {
		if (this.#disposed || this.#finishPromise || this.#inflight) return;
		if (this.#bytes - this.#tickBaseBytes < PARTIAL_INTERVAL_BYTES) return;
		const covered = this.#bytes;
		this.#tickBaseBytes = covered;
		const controller = new AbortController();
		this.#inflight = controller;
		this.#inflightCovered = covered;
		const wav = wavWrapPcm16(Buffer.concat(this.#chunks, covered));
		const run = (async () => {
			try {
				const text = await this.#transcribe(wav, controller.signal);
				if (this.#disposed || this.#inflight !== controller) return;
				this.#partialText = text.trim();
				this.#partialBytes = covered;
				this.#onPartial?.(this.#partialText, covered);
			} catch {
				// Partial failures are swallowed: the final transcribe decides. Rewind the tick
				// base to the last covered bytes so the next 2 s of audio re-ticks promptly.
				if (!this.#disposed && this.#inflight === controller) this.#tickBaseBytes = this.#partialBytes;
			} finally {
				if (this.#inflight === controller) {
					this.#inflight = null;
					this.#inflightPromise = null;
					this.#inflightCovered = 0;
				}
			}
		})();
		this.#inflightPromise = run;
	}

	async #finish(): Promise<string> {
		if (this.#bytes === 0) return "";
		if (this.#inflight && this.#inflightPromise && this.#inflightCovered >= this.#bytes) {
			await this.#inflightPromise;
			if (!this.#disposed && this.#partialBytes >= this.#bytes) return this.#partialText;
		} else if (this.#inflight) {
			// Settle the aborted partial before the final request so at most one STT request
			// is ever in flight at a time.
			const pending = this.#inflightPromise;
			this.#inflight.abort();
			this.#inflight = null;
			this.#inflightPromise = null;
			this.#inflightCovered = 0;
			if (pending) await pending;
		}
		if (this.#partialBytes >= this.#bytes) return this.#partialText;
		const controller = new AbortController();
		this.#inflight = controller;
		try {
			const text = await this.#transcribe(wavWrapPcm16(this.snapshot()), controller.signal);
			this.#partialText = text.trim();
			this.#partialBytes = this.#bytes;
			return this.#partialText;
		} finally {
			if (this.#inflight === controller) this.#inflight = null;
		}
	}
}
