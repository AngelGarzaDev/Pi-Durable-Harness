// Message refs ("m00001") for the billion-context port.
// Ported from billion-context (acp-kernel) src/extensions/billion-context/refs.ts, MIT, https://github.com/ranxianglei/billion-context
// PORT: the kernel assigns refs with a mutable map (assignRefs, restampRefsToLedger, BLOCKED bindings).
// Here refs are derived from the transcript order instead: the Nth transcript entry that carries model
// messages is m0000N. The transcript is append-only and a fork copies its prefix, so these refs stay stable.
import type { EntryId, EntryRecord } from "@earendil-works/pi-durable";

const REF_WIDTH = 5;
const MIN_INDEX = 1;
const MAX_INDEX = 9_999_999;
const REF_PATTERN = /^m0*(\d{1,7})$/;

export function indexToRef(index: number): string {
	if (!Number.isInteger(index) || index < MIN_INDEX || index > MAX_INDEX) {
		throw new RangeError(`ref index out of bounds: ${index} (allowed ${MIN_INDEX}-${MAX_INDEX})`);
	}
	return `m${String(index).padStart(REF_WIDTH, "0")}`;
}

export function refToIndex(ref: string): number | null {
	const match = REF_PATTERN.exec(ref.trim().toLowerCase());
	if (!match) return null;
	const index = Number(match[1]);
	return index < MIN_INDEX || index > MAX_INDEX ? null : index;
}

export type RefMap = {
	/** Entry id to ref, for entries that carry model messages. */
	readonly refOf: ReadonlyMap<EntryId, string>;
	/** Ref to entry, the inverse of refOf. */
	readonly entryOf: ReadonlyMap<string, EntryRecord>;
	/** The entries that have a ref, oldest first. */
	readonly ordered: readonly EntryRecord[];
};

/** Assigns refs to the model-bearing entries of a transcript, oldest first. Entries without model messages get none. */
export function assignEntryRefs(entries: readonly EntryRecord[]): RefMap {
	const refOf = new Map<EntryId, string>();
	const entryOf = new Map<string, EntryRecord>();
	const ordered: EntryRecord[] = [];
	for (const entry of entries) {
		if (!entry.model || entry.model.length === 0) continue;
		if (entry.kind === "pi.system") continue; // the system prompt is not conversation; it is never folded or numbered
		const ref = indexToRef(ordered.length + 1);
		refOf.set(entry.id, ref);
		entryOf.set(ref, entry);
		ordered.push(entry);
	}
	return { refOf, entryOf, ordered };
}

/** The valid ref range for the given number of ref-bearing entries, for tool errors and the per-request note. */
export function validRefRange(count: number): string {
	return count === 0 ? "none (no entries yet)" : `m00001–${indexToRef(count)}`;
}
