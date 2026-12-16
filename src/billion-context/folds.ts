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

/** Tools whose exchanges are protected from folding (Card 3), with upstream #4348 aging for compress: only the newest COMPRESS_EXCHANGE_KEEP_RECENT compress exchanges stay pinned; older compress exchanges are foldable like ordinary ones (their summaries live on in the fold replacements). acp_rule never ages. */
const PROTECTED_TOOLS = new Set(["compress", "acp_rule"]);

/** Newest compress exchanges that keep hard protection (upstream COMPRESS_EXCHANGE_KEEP_RECENT). */
export const COMPRESS_EXCHANGE_KEEP_RECENT = 3;

/**
 * Protected refs mapped to the tool that protects them, scanning ALL messages/blocks in transcript
 * order (entries must be oldest-first, as every caller passes them). Each toolCall occurrence is
 * paired with the nearest UNMATCHED preceding result for its id (a per-id queue), so a duplicated
 * toolCallId — a provider quirk or a hand-made entry — cannot let a later successful compress
 * exchange hide behind an earlier bash/failed exchange reusing its id. Protected iff the tool is
 * compress or acp_rule, except a compress occurrence whose paired result isError===true (this
 * port's compress returns isError iff zero ranges folded, so a failed compress folded nothing and
 * stays foldable). acp_rule is protected even on error; an unpaired call is protected. A ref is
 * protected when its entry holds a protected call block, or a result paired with a protected call
 * (an orphan result falls back to its own toolName).
 *
 * Aging (upstream #4348): compress occurrences are counted outcome-blind by distinct toolCallId
 * (a repeated id refreshes recency; failed calls still consume a newest-3 slot, matching upstream
 * collectAgedCompressCallIds). A compress occurrence whose id is outside the newest 3 is NOT
 * protected (and neither is its paired result), even when successful. Calls without an id are
 * never aged. Orphan results have no call to age by and keep the fallback rule above.
 */
export function protectedRefTools(entries: readonly EntryRecord[]): Map<string, string> {
	const isProtected = (name: string, resultIsError: boolean | undefined): boolean =>
		PROTECTED_TOOLS.has(name) && !(name === "compress" && resultIsError === true);
	type CallOcc = { ref: string; id: string; name: string; resultIsError: boolean | undefined; paired: boolean };
	type ResultOcc = { ref: string; call: CallOcc | undefined; toolName: string | undefined; isError: boolean | undefined };
	const map = assignEntryRefs(entries);
	const calls: CallOcc[] = [];
	const results: ResultOcc[] = [];
	const unmatched = new Map<string, CallOcc[]>();
	for (const entry of map.ordered) {
		const ref = map.refOf.get(entry.id)!;
		for (const m of entry.model ?? []) {
			if (m.role === "toolResult") {
				const r = m as unknown as { toolCallId?: unknown; toolName?: unknown; isError?: unknown };
				const callId = typeof r.toolCallId === "string" && r.toolCallId ? r.toolCallId : undefined;
				const queue = callId ? unmatched.get(callId) : undefined;
				const call = queue && queue.length > 0 ? queue.shift() : undefined;
				const isError = typeof r.isError === "boolean" ? r.isError : undefined;
				if (call) {
					call.paired = true;
					call.resultIsError = isError;
				}
				results.push({ ref, call, toolName: typeof r.toolName === "string" ? r.toolName : undefined, isError });
				continue;
			}
			const content = (m as { content?: unknown }).content;
			if (!Array.isArray(content)) continue;
			for (const b of content as { type?: unknown; id?: unknown; name?: unknown }[]) {
				if (b?.type === "toolCall" && typeof b.id === "string" && b.id && typeof b.name === "string") {
					const occ: CallOcc = { ref, id: b.id, name: b.name, resultIsError: undefined, paired: false };
					calls.push(occ);
					const q = unmatched.get(b.id) ?? [];
					q.push(occ);
					unmatched.set(b.id, q);
				}
			}
		}
	}
	// Aged compress ids (#4348): distinct compress call ids in transcript order, newest
	// COMPRESS_EXCHANGE_KEEP_RECENT kept recent; a repeat id moves to the newest end.
	const recentCompressIds: string[] = [];
	for (const c of calls) {
		if (c.name !== "compress") continue;
		const at = recentCompressIds.indexOf(c.id);
		if (at >= 0) recentCompressIds.splice(at, 1);
		recentCompressIds.push(c.id);
		while (recentCompressIds.length > COMPRESS_EXCHANGE_KEEP_RECENT) recentCompressIds.shift();
	}
	const agedCompressIds = new Set<string>();
	for (const c of calls) {
		if (c.name === "compress" && !recentCompressIds.includes(c.id)) agedCompressIds.add(c.id);
	}
	const callProtected = (c: CallOcc): boolean =>
		!(c.name === "compress" && agedCompressIds.has(c.id)) &&
		isProtected(c.name, c.paired ? c.resultIsError : undefined);
	const out = new Map<string, string>();
	for (const c of calls) if (callProtected(c) && !out.has(c.ref)) out.set(c.ref, c.name);
	for (const r of results) {
		if (out.has(r.ref)) continue;
		if (r.call) {
			if (callProtected(r.call)) out.set(r.ref, r.call.name);
		} else if (r.toolName && isProtected(r.toolName, r.isError)) out.set(r.ref, r.toolName);
	}
	return out;
}
/** Refs that cannot be folded because they hold a protected exchange — acp_rule (always), the newest 3 compress exchanges, failed-compress exception aside (see protectedRefTools). */
export function protectedRefs(entries: readonly EntryRecord[]): Set<string> {
	return new Set(protectedRefTools(entries).keys());
}

/** Plans a fold of the entries from startRef to endRef (inclusive). The first covered entry is replaced by the
 *  summary; the rest are omitted. Refuses a range that would split a tool call from its result. */
export function planFold(
	entries: readonly EntryRecord[],
	startRef: string,
	endRef: string,
	summary: string,
	knownProtected?: Map<string, string>,
): FoldPlan {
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
	// Card 3: compress/acp_rule exchanges are always protected — refuse the whole range. This gates
	// NEW folds only: a fold recorded before protection existed stays applied (decompress undoes it);
	// rewriting history here would break the never-rewrite-transcript rule.
	const protectedTools = knownProtected ?? protectedRefTools(entries);
	for (const entry of covered) {
		const ref = map.refOf.get(entry.id)!;
		const tool = protectedTools.get(ref);
		if (tool) {
			const range = `${refs0(covered, map)}–${refs1(covered, map)}`;
			return { ok: false, error: `range ${range} includes protected ${ref} (${tool} exchange); compress and acp_rule exchanges cannot be folded — choose a range that excludes it` };
		}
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
