// Server-global tracking of which conversations are working, for the sidebar indicator (SWI).
// One document watch on pi.live (LiveDoc) per conversation, shared across all sockets — the harness is a
// single in-process object, so per-socket watches (or full Conversation.watch windows) would only multiply
// callback fan-out. State is derived from pi.live exactly like the open chat's #working label
// (workingLabelFromLive), so it cannot stick after abort/error/disconnect. The onFlip callback fires only
// on idle<->working boolean flips: pi.live commits on every streamed partial (<=100ms cadence), and
// broadcasting on label-only changes (tool name etc.) would spam every socket for no visible gain — the
// stored label still updates silently and rides along on the next chats/chats-working message.
// QN1: the same watch also derives the chat's pending-attention items (parked ask_user questions and
// git_push approvals, from the sleeping tool slots in pi.live — exactly pendingQuestions/pendingPushes
// on the open chat's view). A change in the pending key set broadcasts too, even though the working
// boolean does not flip (a parked run stays "working"), so background chats can blink and notify.
import { type ConversationId, type DocumentWatch, type LiveState } from "@earendil-works/pi-durable";
import { pendingQuestions } from "./ask.js";
import { pendingPushes } from "./push-approval.js";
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

type Entry = { watch: DocumentWatch<LiveState> | undefined; label: string | null; attention: AttentionEntry };

export class WorkingTracker {
	readonly #source: LiveSource;
	readonly #onFlip: (working: Record<string, string>, attention: AttentionMap) => void;
	#entries = new Map<number, Entry>();
	#tail: Promise<void> = Promise.resolve();

	constructor(source: LiveSource, onFlip: (working: Record<string, string>, attention: AttentionMap) => void) {
		this.#source = source;
		this.#onFlip = onFlip;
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
			this.#entries.set(id, { watch: undefined, label: workingLabelFromLive(live), attention: attentionFromLive(live) });
			return;
		}
		const entry: Entry = { watch, label: workingLabelFromLive(watch.value), attention: attentionFromLive(watch.value) };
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
		entry.label = workingLabelFromLive(live);
		entry.attention = attentionFromLive(live);
		// Label-only changes (tool name etc.) are stored silently; broadcast on working flips and on
		// pending-attention key-set changes (a parked question appears while the run stays working).
		if ((entry.label !== null) === wasWorking && attentionSignature(entry.attention) === wasAttention) return;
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
