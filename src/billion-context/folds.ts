// Folds for the billion-context port: a fold is one transcript write that replaces or omits earlier entries in the
// model context (Durable ContextEdit). The transcript itself is never rewritten, so the originals stay in storage
// and a fork keeps them. Durable applies the edits when it builds each request, so no request hook is needed.
import type { EntryDraft, EntryRecord, ContextEdit } from "@earendil-works/pi-durable";
import type { Message } from "@earendil-works/pi-ai";
import { assignEntryRefs, refToIndex, validRefRange } from "./refs.js";

export const FOLD_KIND = "bc.fold";

export type FoldData = {
	startRef: string;
	endRef: string;
	summary: string;
	/** Refs of every entry the fold covers, in order. */
	refs: string[];
};

export type FoldPlan = { ok: true; draft: EntryDraft; refs: string[] } | { ok: false; error: string };

/** Plans a fold of the entries from startRef to endRef (inclusive). The first covered entry is replaced by the
 *  summary; the rest are omitted. Refuses a range that would split a tool call from its result. */
export function planFold(entries: readonly EntryRecord[], startRef: string, endRef: string, summary: string): FoldPlan {
	const a = refToIndex(startRef);
	const b = refToIndex(endRef);
	if (a === null) return { ok: false, error: `bad ref: ${startRef}` };
	if (b === null) return { ok: false, error: `bad ref: ${endRef}` };
	if (!summary.trim()) return { ok: false, error: "summary is empty" };
	const map = assignEntryRefs(entries);
	const lo = Math.min(a, b);
	const hi = Math.max(a, b);
	const covered = map.ordered.slice(lo - 1, hi);
	if (covered.length !== hi - lo + 1 || map.ordered.length < hi) return { ok: false, error: `ref out of range: ${startRef}..${endRef} (valid refs: ${validRefRange(map.ordered.length)})` };
	// A tool result must come after the assistant message that calls it, inside the same range.
	const first = covered[0]!;
	const last = covered[covered.length - 1]!;
	const firstRole = first.model?.[0]?.role;
	if (firstRole === "toolResult") {
		// BC13: name the nearest valid start (the tool call this result belongs to) so the first
		// failed attempt is also the last — a bare "include its tool call" sent the model into
		// trial-and-error retries that grew the very context it was trying to shrink.
		const prev = lo >= 2 ? map.ordered[lo - 2] : undefined;
		const prevRef = prev ? map.refOf.get(prev.id) : undefined;
		return { ok: false, error: `range starts at a tool result (${startRef}); include its tool call${prevRef ? ` — start at ${prevRef} instead` : ""}` };
	}
	const after = map.ordered[hi];
	if (after && after.model?.[0]?.role === "toolResult" && last.model?.at(-1)?.role === "assistant") {
		const afterRef = map.refOf.get(after.id);
		return { ok: false, error: `range ends at a tool call whose result follows (${endRef}); include the result${afterRef ? ` — end at ${afterRef} instead` : ""}` };
	}
	// The model sees the range and how to restore it, so it can call decompress without being told the refs.
	const shown = `${summary}\n\n[billion-context] Folded ${refs0(covered, map)}–${refs1(covered, map)} (${covered.length} entries). To see the exact original wording, call decompress(ref: "${refs0(covered, map)}") first; do not guess from the summary.`;
	const summaryMessage: Message = { role: "user", content: [{ type: "text", text: shown }], timestamp: Date.now() };
	const edits: ContextEdit[] = covered.map((entry, i) =>
		i === 0 ? { target: entry.id, action: "replace", messages: [summaryMessage] } : { target: entry.id, action: "omit" },
	);
	const refs = covered.map((e) => map.refOf.get(e.id)!);
	const data: FoldData = { startRef: refs[0]!, endRef: refs[refs.length - 1]!, summary, refs };
	return { ok: true, refs, draft: { kind: FOLD_KIND, data: data as unknown as EntryDraft["data"], edits } };
}

function refs0(covered: readonly EntryRecord[], map: ReturnType<typeof assignEntryRefs>): string {
	return map.refOf.get(covered[0]!.id)!;
}
function refs1(covered: readonly EntryRecord[], map: ReturnType<typeof assignEntryRefs>): string {
	return map.refOf.get(covered[covered.length - 1]!.id)!;
}

/** Folds in the transcript, oldest first: their covered refs and summary. */
export function foldsOf(entries: readonly EntryRecord[]): FoldData[] {
	return entries.filter((e) => e.kind === FOLD_KIND && e.data).map((e) => e.data as unknown as FoldData);
}
