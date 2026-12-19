// Smart Turn end-of-turn client (V0-4). The service (services/turn/, internal-only in compose)
// answers whether the speaker has finished their turn from the last 8 s of 16 kHz PCM16 audio:
// POST /v1/turn -> {"done": bool, "probability": 0..1}. Only the app container calls it; nothing
// is written to disk. An empty base URL means the service is off.
//
// Fallback semantics (card): the call has a 300 ms timeout and ANY failure — off, timeout,
// unreachable, non-2xx, or a bad answer (not JSON, wrong types, probability outside 0..1) —
// answers "done", so the caller falls back to silence-only endpointing and is never blocked
// waiting on this service. check() therefore never throws. A fallback result has
// probability null (no service answer exists) — never fabricate one.

export interface TurnOptions {
	baseUrl: string;
	timeoutMs?: number;
	fetchImpl?: typeof fetch;
}

export interface TurnResult {
	done: boolean;
	// The service's completion probability when it answered; null on fallback.
	probability: number | null;
	source: "service" | "fallback";
}

export const TURN_TIMEOUT_MS = 300;
// 8 s of 16 kHz mono PCM16 — the service window; longer input is cut to its last 8 s here
// (the service truncates the same way, per upstream inference.py).
export const TURN_MAX_AUDIO_BYTES = 8 * 16000 * 2;

const FALLBACK: TurnResult = { done: true, probability: null, source: "fallback" };

export class TurnClient {
	private readonly base: string;
	private readonly timeoutMs: number;
	private readonly doFetch: typeof fetch;

	constructor(private readonly opts: TurnOptions) {
		this.base = opts.baseUrl.replace(/\/+$/, "");
		this.timeoutMs = opts.timeoutMs ?? TURN_TIMEOUT_MS;
		this.doFetch = opts.fetchImpl ?? fetch;
	}

	get available(): boolean {
		return this.base !== "";
	}

	// Ask the service whether the turn in this audio is finished. Never throws: every
	// failure path resolves to the "done" fallback above.
	async check(pcm: Buffer): Promise<TurnResult> {
		if (!this.available || pcm.length === 0) return FALLBACK;
		const audio = pcm.length > TURN_MAX_AUDIO_BYTES ? Buffer.from(pcm.subarray(pcm.length - TURN_MAX_AUDIO_BYTES)) : pcm;
		let res: Response;
		try {
			res = await this.doFetch(this.base + "/v1/turn", {
				method: "POST",
				headers: { "Content-Type": "application/octet-stream" },
				body: new Uint8Array(audio),
				signal: AbortSignal.timeout(this.timeoutMs),
			});
		} catch {
			return FALLBACK;
		}
		if (!res.ok) return FALLBACK;
		let body: unknown;
		try {
			body = await res.json();
		} catch {
			return FALLBACK;
		}
		if (!body || typeof body !== "object" || Array.isArray(body)) return FALLBACK;
		const { done, probability } = body as { done?: unknown; probability?: unknown };
		if (typeof done !== "boolean") return FALLBACK;
		if (typeof probability !== "number" || !Number.isFinite(probability) || probability < 0 || probability > 1) return FALLBACK;
		return { done, probability, source: "service" };
	}

	// Convenience for callers that only need the endpointing decision.
	async isDone(pcm: Buffer): Promise<boolean> {
		return (await this.check(pcm)).done;
	}
}
