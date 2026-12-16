// In-memory index of every conversation the harness knows about (Arch C, card C1).
// Filled once at startup from a scanConversations scan and kept current at the
// server's creation seams, so chatList() can list chats without rescanning the
// harness on every call. Only identity fields live here — id, fork parent and
// task ownership — because those are immutable for a conversation. Title,
// folder, activity and working state are derived at read time from the
// server's existing in-memory maps, so renames/stamps never mutate the index.
//
// Records come in two shapes, both normalised on the way in:
// - the harness ConversationRecord from scanConversations, where the fork
//   parent is `parent.conversationId` and task ownership is the presence of
//   `owner` (node_modules/@earendil-works/pi-durable/dist/types.d.ts:
//   ConversationRecord; the server's old chatList filter was `r.owner ===
//   undefined` for exactly this);
// - this module's own {id, parentId, taskOwned} record, used at creation
//   seams where the server knows only the new id plus the ownership it just
//   requested (a Conversation handle exposes no parent/owner).

export interface ConversationIndexRecord {
	readonly id: number;
	/** Fork source conversation id, or null when the chat was not forked. */
	readonly parentId: number | null;
	/** True for task-owned delegate children (ConversationRecord.owner set). */
	readonly taskOwned: boolean;
}

/** The harness ConversationRecord fields the index needs (structural subset). */
export interface ConversationRecordLike {
	readonly id: number;
	readonly parent?: { readonly conversationId: number } | null;
	readonly owner?: unknown;
}

export type ConversationIndexInput = ConversationIndexRecord | ConversationRecordLike;

function normalize(input: ConversationIndexInput): ConversationIndexRecord {
	if ("parentId" in input || "taskOwned" in input) {
		const record = input as ConversationIndexRecord;
		return { id: record.id, parentId: record.parentId ?? null, taskOwned: record.taskOwned ?? false };
	}
	const record = input as ConversationRecordLike;
	return {
		id: record.id,
		parentId: record.parent?.conversationId ?? null,
		// Mirrors the old chatList filter exactly: owner present (not undefined) means task-owned.
		taskOwned: record.owner !== undefined,
	};
}

export class ConversationIndex {
	readonly #records = new Map<number, ConversationIndexRecord>();
	readonly #tombstones = new Set<number>();

	/** Replace all contents from a scan (startup fill). Dedupes by id, later record wins, and clears tombstones — a fresh scan is authoritative, e.g. after a restart. */
	fillFromRecords(records: Iterable<ConversationIndexInput>): void {
		this.#records.clear();
		this.#tombstones.clear();
		for (const input of records) {
			const record = normalize(input);
			this.#records.set(record.id, record);
		}
	}

	/** Add one conversation. Idempotent: re-adding an id updates parentId/taskOwned and never duplicates. A tombstoned id is refused, so a late add cannot resurrect a deleted chat (only fillFromRecords clears tombstones). */
	add(record: ConversationIndexInput): void {
		const normalized = normalize(record);
		if (this.#tombstones.has(normalized.id)) return;
		this.#records.set(normalized.id, normalized);
	}

	/** Remove one conversation and tombstone its id against late adds. */
	remove(id: number): void {
		this.#records.delete(id);
		this.#tombstones.add(id);
	}

	/** Alias for remove(): the delete seam in the server tombstones through here. */
	tombstone(id: number): void {
		this.remove(id);
	}

	/** A copy of one record, or undefined when the id is not indexed. */
	get(id: number): ConversationIndexRecord | undefined {
		const record = this.#records.get(id);
		return record ? { ...record } : undefined;
	}

	has(id: number): boolean {
		return this.#records.has(id);
	}

	size(): number {
		return this.#records.size;
	}

	/** Indexed ids sorted by numeric id ascending. */
	ids(): number[] {
		return this.all().map((r) => r.id);
	}

	/** Copies of all records sorted by numeric id ascending (never the live map). */
	all(): ConversationIndexRecord[] {
		return [...this.#records.values()]
			.sort((a, b) => a.id - b.id)
			.map((r) => ({ ...r }));
	}
}
