// Server end-of-turn for one voice turn (Card T1b). On an end-of-turn
// "silence" the last 8 s of buffered audio goes to the turn-detection
// service: "done" closes the turn at once; "not done" arms a timer for the
// remainder of the total-quiet budget (turnFallbackSilenceMs, measured from
// the turn.end receipt) — new frames cancel it, and on fire the turn closes
// anyway. manual/cap/model close at once. Closing is idempotent.

export type TurnEndReason = "silence" | "model" | "manual" | "cap";

export interface TurnCheckResult {
	done: boolean;
}

export interface TurnControllerDeps {
	check: (pcm: Buffer) => Promise<TurnCheckResult>;
	fallbackMs: number;
	onClose: (reason: TurnEndReason) => void;
	setTimeoutFn?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
	clearTimeoutFn?: (handle: ReturnType<typeof setTimeout>) => void;
	nowFn?: () => number;
}

export class TurnEndController {
	readonly #check: (pcm: Buffer) => Promise<TurnCheckResult>;
	readonly #fallbackMs: number;
	readonly #onClose: (reason: TurnEndReason) => void;
	readonly #setTimeout: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
	readonly #clearTimeout: (handle: ReturnType<typeof setTimeout>) => void;
	readonly #now: () => number;
	#timer: ReturnType<typeof setTimeout> | null = null;
	#closed = false;
	#disposed = false;
	#checkPending = false;
	#framesDuringCheck = false;

	constructor(deps: TurnControllerDeps) {
		this.#check = deps.check;
		this.#fallbackMs = deps.fallbackMs;
		this.#onClose = deps.onClose;
		this.#setTimeout = deps.setTimeoutFn ?? ((fn, ms) => setTimeout(fn, ms));
		this.#clearTimeout = deps.clearTimeoutFn ?? ((handle) => clearTimeout(handle));
		this.#now = deps.nowFn ?? (() => Date.now());
	}

	get closed(): boolean {
		return this.#closed;
	}

	async handleSilence(pcmTail: Buffer): Promise<void> {
		if (this.#closed || this.#disposed) return;
		const startedAt = this.#now();
		this.#checkPending = true;
		this.#framesDuringCheck = false;
		let done = true;
		try {
			done = (await this.#check(pcmTail)).done;
		} catch {
			done = true;
		}
		this.#checkPending = false;
		if (this.#closed || this.#disposed) return;
		// Speech resumed while the check was in flight: this verdict is stale.
		// Stay open; a later turn.end silence re-checks with the fresh tail.
		if (this.#framesDuringCheck) return;
		if (done) {
			this.close("silence");
			return;
		}
		const remaining = this.#fallbackMs - (this.#now() - startedAt);
		if (remaining <= 0) {
			this.close("silence");
			return;
		}
		this.#clearTimer();
		const timer = this.#setTimeout(() => {
			this.#timer = null;
			this.close("silence");
		}, remaining);
		this.#timer = timer;
		try {
			(timer as { unref?: () => void }).unref?.();
		} catch {
			// Fake timers in tests have no unref; real timers do.
		}
	}

	noteFrames(): void {
		this.#clearTimer();
		if (this.#checkPending) this.#framesDuringCheck = true;
	}

	closeNow(reason: TurnEndReason): void {
		this.close(reason);
	}

	close(reason: TurnEndReason): void {
		if (this.#closed || this.#disposed) return;
		this.#clearTimer();
		this.#closed = true;
		this.#onClose(reason);
	}

	dispose(): void {
		this.#disposed = true;
		this.#clearTimer();
	}

	#clearTimer(): void {
		if (this.#timer !== null) {
			this.#clearTimeout(this.#timer);
			this.#timer = null;
		}
	}
}
