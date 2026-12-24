// Server-global tracking of which conversations are working, for the sidebar indicator (SWI).
// One document watch on pi.live (LiveDoc) per conversation, shared across all sockets — the harness is a
// single in-process object, so per-socket watches (or full Conversation.watch windows) would only multiply
// callback fan-out. State is derived from pi.live exactly like the open chat's #working label
// (workingLabelFromLive), so it cannot stick after abort/error/disconnect. The onFlip callback fires only
// on idle<->working boolean flips: pi.live commits on every streamed partial (<=100ms cadence), and
// broadcasting on label-only changes (tool name etc.) would spam every socket for no visible gain — the
// stored label still updates silently and rides along on the next chats/chats-working message.
// QN1: the same watch also derives the chat's pending-attention items (parked ask_user questions and
// github_push approvals, from the sleeping tool slots in pi.live — exactly pendingQuestions/pendingPushes
// on the open chat's view). A change in the pending key set broadcasts too, even though the working
// boolean does not flip (a parked run stays "working"), so background chats can blink and notify.
import { type ConversationId, type DocumentWatch, type LiveState } from "@earendil-works/pi-durable";
import { pendingQuestions } from "./ask.js";
import { failureNotice } from "../chats/notice.js";
import { pendingPushes } from "../git/push-approval.js";
import { workingLabelFromLive } from "./working.js";

/** The two harness reads the tracker needs, bound to a context by the caller (the server passes its context). */
export interface LiveSource {
	watchDoc(id: ConversationId): Promise<DocumentWatch<LiveState> | undefined>;
	snapshotLive(id: ConversationId): Promise<LiveState | undefined>;
}

// One chat's pending-attention items, the wire-light slice the browser needs for the blinking dot
// and the notification body (full card details stay on the open chat's view message).
export type AttentionEntry = {
	questions: { key: string; question: string }[];
	pushes: { key: string; branch?: string; reason?: string }[];
};
export type AttentionMap = Record<string, AttentionEntry>;

// VF1: one NEW main-model failure (reason "model_error"), fired by the tracker only when its taskId
// changes to a value not seen for that chat — never for the failure seeded at attach time.
export type ModelFailureInfo = { taskId?: string; reason: string; detail?: string };

function attentionFromLive(live: unknown): AttentionEntry {
	const docs = { "pi.live": live } as Record<string, unknown>;
	return {
		questions: pendingQuestions(docs).map((q) => ({ key: q.key, question: q.question })),
		pushes: pendingPushes(docs).map((p) => ({
			key: p.key,
			...(typeof p.branch === "string" && p.branch ? { branch: p.branch } : {}),
			...(typeof p.reason === "string" && p.reason ? { reason: p.reason } : {}),
		})),
	};
}

function attentionSignature(entry: AttentionEntry): string {
	return [...entry.questions.map((q) => `q:${q.key}`), ...entry.pushes.map((p) => `p:${p.key}`)].join("\n");
}

type Entry = { watch: DocumentWatch<LiveState> | undefined; label: string | null; attention: AttentionEntry; failed: string | undefined; failedTaskId: string | undefined };

// The newest run's failure notice for one live doc (Card 4D), via the same failureNotice the open
// chat's view uses. A working (new) run clears any older failure: pi.live may still carry the old
// runFailure while the new run is busy, so the label check comes first.
function failedFromLive(live: unknown, label: string | null): string | undefined {
	if (label !== null) return undefined;
	return failureNotice({ "pi.live": live });
}

// The raw newest failure behind failedFromLive (VF1): same idle-only gate, carrying the run taskId
// the durable-entry dedupe keys on. Undefined taskId means an older harness shape — callers then
// dedupe on the notice text changing instead.
function failureRawFromLive(live: unknown, label: string | null): ModelFailureInfo | undefined {
	if (label !== null) return undefined;
	const failure = (live as { runFailure?: { taskId?: unknown; reason?: unknown; detail?: unknown } } | undefined)?.runFailure;
	if (!failure || typeof failure.reason !== "string") return undefined;
	return {
		taskId: typeof failure.taskId === "string" && failure.taskId ? failure.taskId : undefined,
		reason: failure.reason,
		detail: typeof failure.detail === "string" && failure.detail ? failure.detail : undefined,
	};
}

export class WorkingTracker {
	readonly #source: LiveSource;
	readonly #onFlip: (working: Record<string, string>, attention: AttentionMap) => void;
	readonly #onIdle: ((id: number) => void) | undefined;
	readonly #onFailure: ((id: number, failure: ModelFailureInfo) => void) | undefined;
	#entries = new Map<number, Entry>();
	#tail: Promise<void> = Promise.resolve();

	constructor(source: LiveSource, onFlip: (working: Record<string, string>, attention: AttentionMap) => void, options?: { onIdle?: (id: number) => void; onFailure?: (id: number, failure: ModelFailureInfo) => void }) {
		this.#source = source;
		this.#onFlip = onFlip;
		this.#onIdle = options?.onIdle;
		this.#onFailure = options?.onFailure;
	}

	/** The current working label for a chat, or null when idle/untracked. */
	label(id: number): string | null {
		return this.#entries.get(id)?.label ?? null;
	}

	/** Id -> label for every chat currently working (JSON-ready: keys are strings). */
	workingMap(): Record<string, string> {
		const out: Record<string, string> = {};
		for (const [id, entry] of this.#entries) if (entry.label) out[String(id)] = entry.label;
		return out;
	}

	/** Id -> light pending-attention items for every chat with a parked question/push (JSON-ready). */
	attentionMap(): AttentionMap {
		const out: AttentionMap = {};
		for (const [id, entry] of this.#entries) {
			if (entry.attention.questions.length || entry.attention.pushes.length) out[String(id)] = entry.attention;
		}
		return out;
	}

	/** Id -> failure notice for every chat whose last run failed (JSON-ready: keys are strings). */
	failedMap(): Record<string, string> {
		const out: Record<string, string> = {};
		for (const [id, entry] of this.#entries) if (entry.failed) out[String(id)] = entry.failed;
		return out;
	}

	/** The pending-attention items for one chat, or undefined when nothing is waiting. */
	attention(id: number): AttentionEntry | undefined {
		const entry = this.#entries.get(id)?.attention;
		return entry && (entry.questions.length || entry.pushes.length) ? entry : undefined;
	}
	/** Make the watch set match `ids` (attach missing, stop removed). Serialized; never rejects. */
	refresh(ids: Iterable<number>): Promise<void> {
		const wanted = [...ids];
		this.#tail = this.#tail.then(() => this.#refresh(wanted)).catch((error) => {
			console.error("working tracker refresh failed:", error);
		});
		return this.#tail;
	}

	async #refresh(ids: number[]): Promise<void> {
		const wanted = new Set(ids);
		for (const [id, entry] of [...this.#entries]) {
			if (wanted.has(id)) continue;
			this.#entries.delete(id);
			await entry.watch?.stop().catch(() => {});
		}
		for (const id of wanted) {
			const existing = this.#entries.get(id);
			if (existing?.watch) continue;
			// No watch yet (new chat, or a previous watchDoc that returned undefined): (re)attach or re-seed.
			await this.#attach(id);
		}
	}

	async #attach(id: number): Promise<void> {
		const cid = id as unknown as ConversationId;
		let watch: DocumentWatch<LiveState> | undefined;
		try {
			watch = await this.#source.watchDoc(cid);
		} catch {
			watch = undefined;
		}
		if (!watch) {
			// pi.live always exists for a created conversation, so this is defensive: seed from a snapshot
			// and let the next refresh() retry the watch.
			let live: LiveState | undefined;
			try {
				live = await this.#source.snapshotLive(cid);
			} catch {
				live = undefined;
			}
			const label = workingLabelFromLive(live);
			this.#entries.set(id, { watch: undefined, label, attention: attentionFromLive(live), failed: failedFromLive(live, label), failedTaskId: failureRawFromLive(live, label)?.taskId });
			return;
		}
		const seededLabel = workingLabelFromLive(watch.value);
		const entry: Entry = { watch, label: seededLabel, attention: attentionFromLive(watch.value), failed: failedFromLive(watch.value, seededLabel), failedTaskId: failureRawFromLive(watch.value, seededLabel)?.taskId };
		this.#entries.set(id, entry);
		watch.start(async (call) => {
			if (call.kind !== "value") return;
			// refresh()/stopAll() may have dropped this entry while the callback was queued.
			if (this.#entries.get(id) !== entry) return;
			this.#setState(id, entry, call.value);
		});
	}

	#setState(id: number, entry: Entry, live: unknown): void {
		const wasWorking = entry.label !== null;
		const wasAttention = attentionSignature(entry.attention);
		const wasFailed = entry.failed;
		const wasFailedTaskId = entry.failedTaskId;
		entry.label = workingLabelFromLive(live);
		entry.attention = attentionFromLive(live);
		entry.failed = failedFromLive(live, entry.label);
		const rawFailure = failureRawFromLive(live, entry.label);
		entry.failedTaskId = rawFailure?.taskId;
		// Label-only changes (tool name etc.) are stored silently; broadcast on working flips, on
		// pending-attention key-set changes (a parked question appears while the run stays working),
		// and on a new failure (message change) even while idle (Card 4D).
		if (
			(entry.label !== null) === wasWorking &&
			attentionSignature(entry.attention) === wasAttention &&
			entry.failed === wasFailed &&
			entry.failedTaskId === wasFailedTaskId
		)
			return;
		if (wasWorking && entry.label === null && this.#onIdle) {
			try {
				this.#onIdle(id);
			} catch (error) {
				console.error("working idle callback failed:", error);
			}
		}
		// VF1: log each NEW model_error durably (server callback writes the entry). Deduped by taskId
		// (or by notice-text change when no taskId is carried); #attach seeding never reaches here.
		if (rawFailure?.reason === "model_error" && this.#onFailure && (rawFailure.taskId ? wasFailedTaskId !== rawFailure.taskId : wasFailed !== entry.failed)) {
			try {
				this.#onFailure(id, rawFailure);
			} catch (error) {
				console.error("working failure callback failed:", error);
			}
		}
		try {
			this.#onFlip(this.workingMap(), this.attentionMap());
		} catch (error) {
			console.error("working flip broadcast failed:", error);
		}
	}

	/** Stop every watch (server shutdown, before harness.close). */
	async stopAll(): Promise<void> {
		const entries = [...this.#entries.values()];
		this.#entries.clear();
		await Promise.all(entries.map((e) => e.watch?.stop().catch(() => {})));
	}
}
