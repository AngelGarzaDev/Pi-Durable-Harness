// Server barge-in decision (PLAN Card B2): while the browser has playback
// paused for a tentative speech turn, this engine decides confirm or cancel
// from the new turn's partial transcripts and buffered-speech length, inside
// the client's 2 s decision window. Confirm when the partials hold at least
// two real words, or speech has lasted ~1 s even without words; pure
// acknowledgements never confirm. Cancel on an empty/ack-only close or when
// the 2 s window expires undecided. First decision wins; the decision is
// sent (by the caller's sendDecision) with the OLD paused reply turnId, and
// for a cancelled barge turn it must land before that turn's turn.closed or
// the client would force its thinking phase (B1/D-B1 trace). The caller owns
// the side effects: onConfirm may return the heard-text note prefix read from
// the reply timeline, onCancel keeps the server speaking.
import { TURN_SAMPLE_RATE } from "./transcriber.js";
import type { VoiceChatId } from "../../shared/protocol.js";

export type InterruptDecision = "confirm" | "cancel";

export interface InterruptInfo {
	oldTurnId: number;
	chatId: VoiceChatId;
	playedSamples?: number;
	bargeTurnId?: number;
}

export interface InterruptDeps {
	sendDecision: (decision: InterruptDecision, info: InterruptInfo) => void;
	onConfirm?: (info: InterruptInfo) => string | undefined;
	onCancel?: (info: InterruptInfo) => void;
	timeoutMs?: number;
	confirmSpeechMs?: number;
	setTimeoutFn?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
	clearTimeoutFn?: (handle: ReturnType<typeof setTimeout>) => void;
}

export const INTERRUPT_TIMEOUT_MS = 2000;
export const INTERRUPT_CONFIRM_SPEECH_MS = 1000;

// The card's acknowledgement list, longest phrases first for stripping.
const ACK_PHRASES = ["got it", "mm-hmm", "uh-huh", "yeah", "okay", "right", "sure"] as const;

function wordTokens(text: string): string[] {
	return text.toLowerCase().match(/[a-z][a-z'-]*/g) ?? [];
}

function withoutAcks(tokens: string[]): string[] {
	const rest = [...tokens];
	let changed = true;
	while (changed) {
		changed = false;
		for (const phrase of ACK_PHRASES) {
			const parts = phrase.split(" ");
			for (let i = 0; i + parts.length <= rest.length; i++) {
				if (parts.every((p, j) => rest[i + j] === p)) {
					rest.splice(i, parts.length);
					changed = true;
					break;
				}
			}
		}
	}
	return rest;
}

export function isAckOnly(text: string): boolean {
	const tokens = wordTokens(text);
	return tokens.length > 0 && withoutAcks(tokens).length === 0;
}

export function realWordCount(text: string): number {
	return withoutAcks(wordTokens(text)).length;
}

export interface HeardTimelineEntry {
	text: string;
	startSample: number;
	endSample: number;
}

// Heard text at a played-sample count: every fully played phrase, plus the
// cut phrase's words in proportion to its played share (floor). No count (or
// zero) means nothing is claimed heard — never an overstatement.
export function heardText(timeline: readonly HeardTimelineEntry[] | undefined, playedSamples: number | undefined): string {
	if (!timeline || timeline.length === 0 || playedSamples === undefined || !(playedSamples > 0)) return "";
	const parts: string[] = [];
	for (const entry of timeline) {
		if (playedSamples >= entry.endSample) {
			const text = entry.text.replace(/\s+/g, " ").trim();
			if (text) parts.push(text);
			continue;
		}
		if (playedSamples > entry.startSample && entry.endSample > entry.startSample) {
			const frac = (playedSamples - entry.startSample) / (entry.endSample - entry.startSample);
			const words = entry.text.replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
			const take = Math.floor(frac * words.length);
			if (take > 0) parts.push(words.slice(0, take).join(" "));
		}
		break;
	}
	return parts.join(" ").replace(/\s+/g, " ").trim();
}

export function heardNote(timeline: readonly HeardTimelineEntry[] | undefined, playedSamples: number | undefined): string {
	const heard = heardText(timeline, playedSamples);
	return heard ? `[You were cut off after: "${heard.replace(/"/g, "'")}"]` : "";
}

function speechMsFromBytes(bufferedBytes: number): number {
	return Math.max(0, bufferedBytes) / (TURN_SAMPLE_RATE * 2) * 1000;
}

type Phase = "idle" | "pending" | "confirmed" | "cancelled";

export class InterruptController {
	readonly #deps: InterruptDeps;
	readonly #setTimeout: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
	readonly #clearTimeout: (handle: ReturnType<typeof setTimeout>) => void;
	readonly #timeoutMs: number;
	readonly #confirmSpeechMs: number;
	#phase: Phase = "idle";
	#oldTurnId = -1;
	#chatId: VoiceChatId = null;
	#playedSamples: number | undefined;
	#bargeTurnId: number | undefined;
	#lastText = "";
	#heardNote = "";
	#timer: ReturnType<typeof setTimeout> | null = null;

	constructor(deps: InterruptDeps) {
		this.#deps = deps;
		this.#setTimeout = deps.setTimeoutFn ?? ((fn, ms) => setTimeout(fn, ms));
		this.#clearTimeout = deps.clearTimeoutFn ?? ((handle) => clearTimeout(handle));
		this.#timeoutMs = deps.timeoutMs ?? INTERRUPT_TIMEOUT_MS;
		this.#confirmSpeechMs = deps.confirmSpeechMs ?? INTERRUPT_CONFIRM_SPEECH_MS;
	}

	get phase(): Phase {
		return this.#phase;
	}

	get heardNote(): string {
		return this.#heardNote;
	}

	get info(): InterruptInfo {
		return {
			oldTurnId: this.#oldTurnId,
			chatId: this.#chatId,
			...(this.#playedSamples !== undefined ? { playedSamples: this.#playedSamples } : {}),
			...(this.#bargeTurnId !== undefined ? { bargeTurnId: this.#bargeTurnId } : {}),
		};
	}

	// playback.paused for the old reply turn opens the decision window. One
	// window at a time: a second begin while undecided/settled is ignored.
	begin(oldTurnId: number, chatId: VoiceChatId, playedSamples?: number): boolean {
		// A settled window that was never adopted (timed out / resumed before any
		// barge turn arrived) is a leftover, not a live window: reset and reopen.
		if (this.#phase !== "idle" && this.#phase !== "pending" && this.#bargeTurnId === undefined) this.#reset();
		if (this.#phase !== "idle") return false;
		this.#phase = "pending";
		this.#oldTurnId = oldTurnId;
		this.#chatId = chatId;
		this.#playedSamples = playedSamples !== undefined && Number.isFinite(playedSamples) && playedSamples > 0 ? Math.floor(playedSamples) : undefined;
		this.#bargeTurnId = undefined;
		this.#lastText = "";
		this.#heardNote = "";
		this.#clearTimer();
		const timer = this.#setTimeout(() => {
			this.#timer = null;
			this.#decide("cancel");
		}, this.#timeoutMs);
		this.#timer = timer;
		try {
			(timer as { unref?: () => void }).unref?.();
		} catch {
			// Fake timers in tests have no unref; real timers do.
		}
		return true;
	}

	// The barge turn is the first newer turn after the paused one.
	adoptTurn(turnId: number): boolean {
		if (this.#phase !== "pending" || this.#bargeTurnId !== undefined || turnId <= this.#oldTurnId) return false;
		this.#bargeTurnId = turnId;
		return true;
	}

	isAwaitingAdoption(turnId: number): boolean {
		return this.#phase === "pending" && this.#bargeTurnId === undefined && turnId > this.#oldTurnId;
	}

	isBargeTurn(turnId: number): boolean {
		return this.#phase !== "idle" && this.#bargeTurnId === turnId;
	}

	notePartial(text: string, bufferedBytes: number): void {
		if (this.#phase !== "pending") return;
		this.#lastText = text;
		this.#evaluate(text, speechMsFromBytes(bufferedBytes));
	}

	noteSpeech(bufferedBytes: number): void {
		if (this.#phase !== "pending") return;
		this.#evaluate(this.#lastText, speechMsFromBytes(bufferedBytes));
	}

	// The barge turn is closing: settle now (before its turn.closed is sent).
	// Returns the standing decision, or undefined when no window is open.
	noteClose(text: string, bufferedBytes: number): InterruptDecision | undefined {
		if (this.#phase === "idle") return undefined;
		if (this.#phase === "pending") {
			if (text.trim() === "" || isAckOnly(text)) this.#decide("cancel");
			else if (realWordCount(text) >= 2) this.#decide("confirm");
			else if (speechMsFromBytes(bufferedBytes) >= this.#confirmSpeechMs) this.#decide("confirm");
			else this.#decide("cancel");
		}
		return this.#phase === "confirmed" ? "confirm" : "cancel";
	}

	// The client resumed playback itself (its local timeout beat ours): settle
	// silently so no second decision is ever sent for this window.
	noteResumed(oldTurnId: number): boolean {
		if (this.#phase !== "pending" || oldTurnId !== this.#oldTurnId) return false;
		this.#phase = "cancelled";
		this.#clearTimer();
		return true;
	}

	// A newer non-barge turn superseded the tentative turn: drop the window
	// without a decision (the client has moved on), settled or not.
	discardPending(): void {
		if (this.#phase === "idle") return;
		this.#reset();
	}

	// The barge turn has closed (submitted or dropped): free the window.
	clearForTurn(turnId: number): void {
		if (this.isBargeTurn(turnId)) this.#reset();
	}

	dispose(): void {
		this.#reset();
	}

	#evaluate(text: string, speechMs: number): void {
		if (this.#phase !== "pending") return;
		if (isAckOnly(text)) return; // acknowledgements never confirm, however long
		if (realWordCount(text) >= 2) {
			this.#decide("confirm");
			return;
		}
		if (speechMs >= this.#confirmSpeechMs) this.#decide("confirm");
	}

	#decide(decision: InterruptDecision): void {
		if (this.#phase !== "pending") return;
		this.#phase = decision === "confirm" ? "confirmed" : "cancelled";
		this.#clearTimer();
		const info = this.info;
		this.#deps.sendDecision(decision, info);
		if (decision === "confirm") {
			const note = this.#deps.onConfirm?.(info);
			if (typeof note === "string") this.#heardNote = note;
		} else {
			this.#deps.onCancel?.(info);
		}
	}

	#clearTimer(): void {
		if (this.#timer !== null) {
			this.#clearTimeout(this.#timer);
			this.#timer = null;
		}
	}

	#reset(): void {
		this.#clearTimer();
		this.#phase = "idle";
		this.#oldTurnId = -1;
		this.#chatId = null;
		this.#playedSamples = undefined;
		this.#bargeTurnId = undefined;
		this.#lastText = "";
		this.#heardNote = "";
	}
}
