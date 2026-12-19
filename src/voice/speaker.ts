// Streaming reply speaker (PLAN S1a): watches a spoken turn's generation snapshots,
// cuts them into phrases (phrases.ts) and feeds TTS one request in flight with up to
// two synthesized phrases ready, while the sender slices PCM into 960-byte kind-2
// frames (20ms @ 24kHz/16-bit) and records each phrase's start/end sample in the turn
// audio timeline (B2 consumes it). The saved reply entry, read at the end via
// finalText, is authoritative over the watched snapshots. A superseded/aborted turn
// stops silently: no reply.end, no error.
import { PhraseCutter, cleanForSpeech } from "./phrases.js";
import type { VoiceChatId, VoiceServerMessage } from "../../shared/protocol.js";

export interface SpeakStreamFn {
	(text: string, onPcm: (pcm: Uint8Array) => void, signal?: AbortSignal): Promise<{ samples: number }>;
}

export interface VoiceSpeakerDeps {
	speakStream: SpeakStreamFn;
	sendPcm: (turnId: number, pcm: Uint8Array) => void;
	sendText?: (msg: VoiceServerMessage) => void;
	now?: () => number;
	statusLines?: readonly string[];
}

export interface AudioTimelineEntry {
	text: string;
	startSample: number;
	endSample: number;
}

export interface SpeakTurnInput {
	turnId: number;
	chatId: VoiceChatId;
	snapshots: AsyncIterable<string>;
	finalText: () => Promise<string> | string;
	signal?: AbortSignal;
	// Epoch-ms when the currently running tool started, or null when no tool runs.
	toolRunningSince?: () => number | null;
}

export interface SpeakTurnResult {
	timeline: AudioTimelineEntry[];
	samples: number;
	aborted: boolean;
}

export const DEFAULT_STATUS_LINES: readonly string[] = [
	"Still working on that.",
	"One moment while I finish this.",
	"Thanks for your patience.",
	"Let me check on that for you.",
	"Almost there, just a moment.",
	"Working on it now.",
];

const FRAME_BYTES = 960; // 20ms of 24kHz 16-bit mono PCM
const MAX_READY = 2; // synthesized phrases buffered beyond the one in flight
const STATUS_AFTER_MS = 2000;
const STATUS_POLL_MS = 100;

interface PhraseJob {
	text: string;
}
interface ReadyPhrase extends PhraseJob {
	pcm: Uint8Array;
}

class AsyncQueue<T> {
	#items: T[] = [];
	#waiters: Array<(v: T | undefined) => void> = [];
	#closed = false;

	push(v: T): void {
		const w = this.#waiters.shift();
		if (w) w(v);
		else this.#items.push(v);
	}
	close(): void {
		this.#closed = true;
		for (const w of this.#waiters.splice(0)) w(undefined);
	}
	async pop(): Promise<T | undefined> {
		const v = this.#items.shift();
		if (v !== undefined) return v;
		if (this.#closed) return undefined;
		return new Promise<T | undefined>((res) => this.#waiters.push(res));
	}
	get length(): number {
		return this.#items.length;
	}
}

const delay = (ms: number): Promise<void> => new Promise((res) => setTimeout(res, ms));

export class VoiceSpeaker {
	#timeline: AudioTimelineEntry[] = [];

	constructor(private readonly deps: VoiceSpeakerDeps) {}

	// The audio timeline of the most recent speakTurn (B2 consumes this).
	get timeline(): AudioTimelineEntry[] {
		return this.#timeline;
	}

	async speakTurn(input: SpeakTurnInput): Promise<SpeakTurnResult> {
		if (input.signal?.aborted) {
			this.#timeline = [];
			return { timeline: [], samples: 0, aborted: true };
		}
		const now = this.deps.now ?? Date.now;
		const controller = new AbortController();
		const signal = controller.signal;
		let failure: unknown;
		let externalAborted = false;
		const fail = (e: unknown): void => {
			if (failure === undefined) failure = e;
			controller.abort();
		};
		const linkAbort = (): void => {
			const onAbort = (): void => { externalAborted = true; controller.abort(); };
			if (input.signal?.aborted) onAbort();
			else input.signal?.addEventListener("abort", onAbort, { once: true });
		};
		linkAbort();

		const cutter = new PhraseCutter();
		const phraseQueue = new AsyncQueue<PhraseJob>();
		const readyQueue = new AsyncQueue<ReadyPhrase>();
		const timeline: AudioTimelineEntry[] = [];
		this.#timeline = timeline;
		let samplesSent = 0;
		let synthBusy = false;

		const statusLines = this.deps.statusLines ?? DEFAULT_STATUS_LINES;
		let statusIndex = 0;
		let lastStatusLine = "";
		let statusForToolSince: number | undefined;
		const maybeStatus = (): void => {
			if (signal.aborted || input.toolRunningSince === undefined) return;
			const since = input.toolRunningSince();
			if (since === null || since === undefined || now() - since <= STATUS_AFTER_MS) return;
			if (statusForToolSince === since) return;
			// Only fill a genuine gap: nothing waiting to synthesize or send.
			if (phraseQueue.length > 0 || readyQueue.length > 0 || synthBusy) return;
			let line = statusLines[statusIndex % statusLines.length];
			statusIndex++;
			if (line === lastStatusLine && statusLines.length > 1) {
				line = statusLines[statusIndex % statusLines.length];
				statusIndex++;
			}
			lastStatusLine = line;
			statusForToolSince = since;
			phraseQueue.push({ text: line });
		};
		const statusTimer = setInterval(maybeStatus, STATUS_POLL_MS);

		const producer = async (): Promise<void> => {
			let it: AsyncIterator<string> | undefined;
			try {
				it = input.snapshots[Symbol.asyncIterator]();
				const iter = it;
				const abortPromise = new Promise<"aborted">((res) => {
					if (signal.aborted) res("aborted");
					else signal.addEventListener("abort", () => res("aborted"), { once: true });
				});
				for (;;) {
					if (signal.aborted) {
						void iter.return?.().catch(() => {});
						break;
					}
					const nextP = iter.next();
					nextP.catch(() => {});
					const raced = await Promise.race([nextP.then((n) => ({ n })), abortPromise.then(() => ({ aborted: true as const }))]);
					if ("aborted" in raced) {
						void iter.return?.().catch(() => {});
						break;
					}
					if (raced.n.done) break;
					for (const phrase of cutter.push(raced.n.value)) phraseQueue.push({ text: phrase });
				}
				if (!signal.aborted) {
					const final = await input.finalText();
					// An empty authoritative read must not discard the watched tail.
					for (const phrase of cutter.finish(final !== "" ? final : undefined)) phraseQueue.push({ text: phrase });
				}
			} catch (e) {
				if (!externalAborted) fail(e);
			} finally {
				phraseQueue.close();
				// Every producer exit returns the iterator: the watch source stops its
				// handle here on natural completion too, not only on abort.
				void it?.return?.().catch(() => {});
			}
		};

		const synth = async (): Promise<void> => {
			try {
				for (;;) {
					const job = await phraseQueue.pop();
					if (job === undefined) break;
					while (readyQueue.length >= MAX_READY && !signal.aborted) await delay(5);
					if (signal.aborted) break;
					synthBusy = true;
					const chunks: Uint8Array[] = [];
					try {
						await this.deps.speakStream(job.text, (pcm) => chunks.push(new Uint8Array(pcm)), signal);
					} finally {
						synthBusy = false;
					}
					if (signal.aborted) break;
					let len = 0;
					for (const c of chunks) len += c.length;
					const pcm = new Uint8Array(len);
					let off = 0;
					for (const c of chunks) {
						pcm.set(c, off);
						off += c.length;
					}
					readyQueue.push({ text: job.text, pcm });
				}
			} catch (e) {
				if (!externalAborted) fail(e);
			} finally {
				readyQueue.close();
			}
		};

		const sender = async (): Promise<void> => {
			try {
				for (;;) {
					const ready = await readyQueue.pop();
					if (ready === undefined) break;
					const startSample = samplesSent;
					let sentBytes = 0;
					for (let off = 0; off < ready.pcm.length; off += FRAME_BYTES) {
						if (signal.aborted) break;
						this.deps.sendPcm(input.turnId, ready.pcm.subarray(off, off + FRAME_BYTES));
						sentBytes += Math.min(FRAME_BYTES, ready.pcm.length - off);
					}
					samplesSent += Math.floor(sentBytes / 2);
					if (sentBytes > 0) timeline.push({ text: ready.text, startSample, endSample: samplesSent });
					if (signal.aborted) break;
				}
			} catch (e) {
				if (!externalAborted) fail(e);
			}
		};

		this.deps.sendText?.({ type: "reply.start", turnId: input.turnId, chatId: input.chatId });
		try {
			await Promise.all([producer(), synth(), sender()]);
		} finally {
			clearInterval(statusTimer);
		}
		if (failure !== undefined && !externalAborted) throw failure;
		const aborted = externalAborted || signal.aborted;
		if (!aborted) this.deps.sendText?.({ type: "reply.end", turnId: input.turnId, chatId: input.chatId });
		return { timeline, samples: samplesSent, aborted };
	}
}

// --- Reply watch source -----------------------------------------------------------
// Structural view of the pi-durable conversation watch the server binds (its context
// stays server-side): method syntax keeps the handle bivariantly assignable.
export interface ReplyWatchHandle {
	value?: unknown;
	start(cb: (call: { kind: string; value?: unknown }) => void): void;
	stop(): Promise<unknown> | void;
}
export interface ReplyWatchConv {
	watch(): Promise<ReplyWatchHandle>;
}

export interface ReplySource {
	snapshots: AsyncIterable<string>;
	toolRunningSince: () => number | null;
}

// A conversation watch yields a ConversationView {entries, docs, before}; the live
// state (run/generation/tools) is the "pi.live" document inside docs. A bare
// document-style handle (watchDoc) carries the live state directly.
function liveOf(value: unknown): Record<string, unknown> | undefined {
	if (typeof value !== "object" || value === null) return undefined;
	const docs = (value as { docs?: unknown }).docs;
	if (typeof docs === "object" && docs !== null) {
		const live = (docs as Record<string, unknown>)["pi.live"];
		if (typeof live === "object" && live !== null) return live as Record<string, unknown>;
	}
	return value as Record<string, unknown>;
}

function snapshotText(live: Record<string, unknown> | undefined): string {
	if (live === undefined) return "";
	const gen = live.generation;
	if (typeof gen !== "object" || gen === null) return "";
	const msg = (gen as { message?: unknown }).message;
	if (typeof msg !== "object" || msg === null) return "";
	const content = (msg as { content?: unknown }).content;
	if (!Array.isArray(content)) return "";
	let text = "";
	for (const block of content) {
		if (typeof block === "object" && block !== null && (block as { type?: unknown }).type === "text") {
			const t = (block as { text?: unknown }).text;
			if (typeof t === "string") text += t;
		}
	}
	return text;
}

function hasGeneration(live: Record<string, unknown> | undefined): boolean {
	if (live === undefined) return false;
	const gen = live.generation;
	return typeof gen === "object" && gen !== null;
}

function hasRun(live: Record<string, unknown> | undefined): boolean {
	if (live === undefined) return false;
	const run = live.run;
	return typeof run === "object" && run !== null;
}

// Builds the snapshot source for one spoken turn from a conversation watch: yields
// whole generation texts as they commit, ends when the run disappears (pi.live.run
// is present exactly while a run is busy; the generation alone can vanish mid-run
// across tool phases), and tracks tool slots for status lines.
export function conversationReplySource(
	conv: ReplyWatchConv,
	opts: { signal?: AbortSignal; now?: () => number },
): ReplySource {
	const now = opts.now ?? Date.now;
	const toolSince = new Map<string, number>();
	let handle: ReplyWatchHandle | undefined;
	let cleaned = false;

	const noteTools = (live: Record<string, unknown> | undefined): void => {
		const tools = live?.tools;
		const running = new Set<string>();
		if (Array.isArray(tools)) {
			for (const slot of tools) {
				if (typeof slot !== "object" || slot === null) continue;
				const name = (slot as { name?: unknown }).name;
				const status = (slot as { status?: unknown }).status;
				if (typeof name === "string" && status === "running") {
					running.add(name);
					if (!toolSince.has(name)) toolSince.set(name, now());
				}
			}
		}
		for (const name of [...toolSince.keys()]) if (!running.has(name)) toolSince.delete(name);
	};

	const toolRunningSince = (): number | null => {
		let earliest: number | null = null;
		for (const ts of toolSince.values()) if (earliest === null || ts < earliest) earliest = ts;
		return earliest;
	};

	const snapshots: AsyncIterable<string> = {
		[Symbol.asyncIterator](): AsyncIterator<string> {
			const queue: string[] = [];
			let waiter: ((r: IteratorResult<string>) => void) | undefined;
			let ended = false;
			let seenGeneration = false;
			let seenRun = false;
			const cleanup = async (): Promise<void> => {
				// No handle yet (watch() still pending): leave cleaned=false so the
				// init path stops the handle when it lands on an ended iterator.
				if (cleaned || handle === undefined) return;
				cleaned = true;
				try {
					await handle.stop();
				} catch {
					// A failed watch stop must not mask the turn outcome.
				}
			};
			const finish = (): void => {
				if (ended) return;
				ended = true;
				if (waiter) {
					const w = waiter;
					waiter = undefined;
					w({ done: true, value: undefined });
				}
				void cleanup();
			};
			const deliver = (text: string): void => {
				if (waiter) {
					const w = waiter;
					waiter = undefined;
					w({ done: false, value: text });
				} else queue.push(text);
			};
			const onValue = (value: unknown): void => {
				if (ended) return;
				const live = liveOf(value);
				noteTools(live);
				const gen = hasGeneration(live);
				if (gen) {
					seenGeneration = true;
					const text = snapshotText(live);
					if (text !== "") deliver(text);
				}
				if (hasRun(live)) seenRun = true;
				else if (seenRun) finish();
				else if (seenGeneration && !gen) finish();
			};
			const onAbort = (): void => {
				finish();
			};
			if (opts.signal?.aborted) {
				// Still create (and immediately stop) nothing: just end.
				finish();
			} else {
				opts.signal?.addEventListener("abort", onAbort, { once: true });
			}
			void (async () => {
				try {
					handle = await conv.watch();
					if (ended) {
						await cleanup();
						return;
					}
					handle.start((call) => {
						if (call.kind === "value") onValue(call.value);
					});
					if (handle.value !== undefined) onValue(handle.value);
					if (opts.signal?.aborted) onAbort();
				} catch {
					finish();
				}
			})();
			return {
				next(): Promise<IteratorResult<string>> {
					const v = queue.shift();
					if (v !== undefined) return Promise.resolve({ done: false, value: v });
					if (ended) return Promise.resolve({ done: true, value: undefined });
					return new Promise((res) => {
						waiter = res;
					});
				},
				async return(): Promise<IteratorResult<string>> {
					finish();
					await cleanup();
					return { done: true, value: undefined };
				},
			};
		},
	};

	return { snapshots, toolRunningSince };
}

export { cleanForSpeech };
