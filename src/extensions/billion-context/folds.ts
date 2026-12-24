// Folds for the billion-context port: a fold is one transcript write that replaces or omits earlier entries in the
// model context (Durable ContextEdit). The transcript itself is never rewritten, so the originals stay in storage
// and a fork keeps them. Durable applies the edits when it builds each request, so no request hook is needed.
import type { EntryDraft, EntryRecord, ContextEdit } from "@earendil-works/pi-durable";
import type { Message } from "@earendil-works/pi-ai";
import { assignEntryRefs, indexToRef, refToIndex, validRefRange } from "./refs.js";

export const FOLD_KIND = "bc.fold";

export type FoldData = {
	startRef: string;
	endRef: string;
	summary: string;
	/** Refs of every entry the fold actually folds, in order (carved protected entries excluded). */
	refs: string[];
	/** P1d tier: 1 for a first fold, +1 per refold generation it supersedes. Absent on pre-P1d folds (read as 1). */
	tier?: number;
	/** P1d: entry ids of the earlier folds this fold supersedes (fully contained folds whose summaries it distills). */
	supersedes?: string[];
	/** BC-P3 harvest accounting: effective unfolded pending offered when this fold was made (upstream #5698 stall detection). Absent on pre-BC-P3 folds. */
	offeredPending?: number;
	/** BC-P3: approx tokens of the source entries this fold harvested. Absent on pre-BC-P3 folds. */
	sourceTokens?: number;
};

export type FoldPlan = { ok: true; draft: EntryDraft; refs: string[]; snappedEnd?: string } | { ok: false; error: string };

/** Newest compress exchanges that keep hard protection (upstream COMPRESS_EXCHANGE_KEEP_RECENT). */
export const COMPRESS_EXCHANGE_KEEP_RECENT = 3;

/** P1b protection configuration (per chat, see settings.ts). Defaults preserve the shipped behaviour:
 *  acp_rule always protected, compress protected for its newest exchanges then aged out. */
export type ProtectionConfig = {
	/** Additional tool names whose exchanges never age out (acp_rule is always in this set). */
	protectedTools?: readonly string[];
	/** Tool names protected only for their newest `compressKeepRecent` distinct-id exchanges (compress is always in this set unless also listed in protectedTools). */
	protectedLatestTools?: readonly string[];
	/** Aging window for compress and protectedLatestTools (default 3; 0 disables latest-protection). */
	compressKeepRecent?: number;
	/** Opt-in: user turn-anchor messages stay verbatim and are carved out of folds. */
	turnAligned?: boolean;
	/** Opt-out (default on): graduated context enforcement (CONTEXT-ENFORCE). */
	enforce?: boolean;
};

function keepRecentWindow(config?: ProtectionConfig): number {
	const n = config?.compressKeepRecent;
	return typeof n === "number" && Number.isFinite(n) ? Math.min(1000, Math.max(0, Math.floor(n))) : COMPRESS_EXCHANGE_KEEP_RECENT;
}

/** Replace lone UTF-16 surrogates with U+FFFD (P1c). Strict UTF-8 gateways reject lone surrogates on
 *  every retry (upstream truncate.ts incident family); summaries are model text and can contain them. */
export function scrubLoneSurrogates(text: string): string {
	let out = "";
	for (let i = 0; i < text.length; i++) {
		const c = text.charCodeAt(i);
		if (c >= 0xd800 && c <= 0xdbff) {
			const n = text.charCodeAt(i + 1);
			if (n >= 0xdc00 && n <= 0xdfff) {
				out += text[i] + text[i + 1];
				i++;
			} else out += "�";
		} else if (c >= 0xdc00 && c <= 0xdfff) out += "�";
		else out += text[i];
	}
	return out;
}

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
 * never aged but stay protected by name; a result whose id matches no queued call pairs with the
 * nearest unmatched preceding call of the same tool name. True orphans keep the toolName fallback
 * and never age (accepted: malformed orphan-heavy transcripts keep those carve-outs).
 */
type CallOcc = { ref: string; id: string | undefined; name: string; resultIsError: boolean | undefined; paired: boolean };
type ResultOcc = { ref: string; call: CallOcc | undefined; toolName: string | undefined; isError: boolean | undefined };

/** Scan every toolCall/toolResult occurrence in transcript order, pairing each result with the
 *  nearest unmatched preceding call for its id (per-id queue). Shared by protectedRefTools
 *  (protection) and planFold (pair-partner closure for carving). */
function scanOccurrences(entries: readonly EntryRecord[]): {
	map: ReturnType<typeof assignEntryRefs>;
	calls: CallOcc[];
	results: ResultOcc[];
} {
	const map = assignEntryRefs(entries);
	const calls: CallOcc[] = [];
	const results: ResultOcc[] = [];
	const unmatched = new Map<string, CallOcc[]>();
	const unmatchedAll: CallOcc[] = [];
	for (const entry of map.ordered) {
		const ref = map.refOf.get(entry.id)!;
		for (const m of entry.model ?? []) {
			if (m.role === "toolResult") {
				const r = m as unknown as { toolCallId?: unknown; toolName?: unknown; isError?: unknown };
				const callId = typeof r.toolCallId === "string" && r.toolCallId ? r.toolCallId : undefined;
				const queue = callId ? unmatched.get(callId) : undefined;
				let call = queue && queue.length > 0 ? queue.shift() : undefined;
				if (!call && typeof r.toolName === "string") {
					// Fallback pairing (reviewer fix): a result whose id matches no queued call pairs
					// with the nearest unmatched preceding call of the same tool name — covers idless
					// or mismatched-id calls so their results cannot be orphaned by a carve.
					for (let i = unmatchedAll.length - 1; i >= 0; i--) {
						if (unmatchedAll[i]!.name === r.toolName) {
							call = unmatchedAll[i];
							break;
						}
					}
				}
				const isError = typeof r.isError === "boolean" ? r.isError : undefined;
				if (call) {
					const at = unmatchedAll.indexOf(call);
					if (at >= 0) unmatchedAll.splice(at, 1);
					call.paired = true;
					call.resultIsError = isError;
				}
				results.push({ ref, call, toolName: typeof r.toolName === "string" ? r.toolName : undefined, isError });
				continue;
			}
			const content = (m as { content?: unknown }).content;
			if (!Array.isArray(content)) continue;
			for (const b of content as { type?: unknown; id?: unknown; name?: unknown }[]) {
				if (b?.type === "toolCall" && typeof b.name === "string") {
					const id = typeof b.id === "string" && b.id ? b.id : undefined;
					const occ: CallOcc = { ref, id, name: b.name, resultIsError: undefined, paired: false };
					calls.push(occ);
					unmatchedAll.push(occ);
					if (id) {
						const q = unmatched.get(id) ?? [];
						q.push(occ);
						unmatched.set(id, q);
					}
				}
			}
		}
	}
	return { map, calls, results };
}

export function protectedRefTools(entries: readonly EntryRecord[], config?: ProtectionConfig): Map<string, string> {
	const keepN = keepRecentWindow(config);
	const alwaysTools = new Set(["acp_rule", ...(config?.protectedTools ?? [])]);
	const latestTools = new Set(["compress", ...(config?.protectedLatestTools ?? [])]);
	const isProtectedName = (name: string, resultIsError: boolean | undefined): boolean => {
		// A failed compress folded nothing (this port returns isError iff zero ranges folded), so it stays foldable.
		if (name === "compress" && resultIsError === true) return false;
		return alwaysTools.has(name) || latestTools.has(name);
	};
	const { map, calls, results } = scanOccurrences(entries);
	// Aged latest-tool ids (#4348 generalized, P1b): per tool name, distinct call ids in transcript
	// order, newest keepN kept recent; a repeat id moves to the newest end. compress is the default
	// latest tool; protectedLatestTools adds more with the same window.
	const recentByTool = new Map<string, string[]>();
	for (const c of calls) {
		if (!latestTools.has(c.name) || c.id === undefined) continue;
		const recent = recentByTool.get(c.name) ?? [];
		const at = recent.indexOf(c.id);
		if (at >= 0) recent.splice(at, 1);
		recent.push(c.id);
		while (recent.length > keepN) recent.shift();
		recentByTool.set(c.name, recent);
	}
	const agedKey = (c: CallOcc): string => `${c.name}\0${c.id}`;
	const agedIds = new Set<string>();
	for (const c of calls) {
		if (latestTools.has(c.name) && c.id !== undefined && !(recentByTool.get(c.name) ?? []).includes(c.id)) agedIds.add(agedKey(c));
	}
	const callProtected = (c: CallOcc): boolean => {
		if (!isProtectedName(c.name, c.paired ? c.resultIsError : undefined)) return false;
		if (alwaysTools.has(c.name)) return true;
		if (keepN === 0) return false;
		if (latestTools.has(c.name) && c.id !== undefined && agedIds.has(agedKey(c))) return false;
		return true;
	};
	const out = new Map<string, string>();
	for (const c of calls) if (callProtected(c) && !out.has(c.ref)) out.set(c.ref, c.name);
	for (const r of results) {
		if (out.has(r.ref)) continue;
		if (r.call) {
			if (callProtected(r.call)) out.set(r.ref, r.call.name);
		} else if (r.toolName && isProtectedName(r.toolName, r.isError) && (alwaysTools.has(r.toolName) || keepN > 0)) out.set(r.ref, r.toolName);
	}
	// P1b turnAligned: user turn anchors stay verbatim (carved out of any fold that spans them).
	if (config?.turnAligned) {
		for (const entry of map.ordered) {
			if (entry.model?.[0]?.role !== "user") continue;
			const ref = map.refOf.get(entry.id)!;
			if (!out.has(ref)) out.set(ref, "turn-anchor");
		}
	}
	return out;
}
/** Refs that cannot be folded because they hold a protected exchange — acp_rule (always), the newest 3 compress exchanges, failed-compress exception aside (see protectedRefTools). */
export function protectedRefs(entries: readonly EntryRecord[], config?: ProtectionConfig): Set<string> {
	return new Set(protectedRefTools(entries, config).keys());
}

/** Plans a fold of the entries from startRef to endRef (inclusive). The first folded entry is replaced by the
 *  summary; other folded entries are omitted; protected entries (and their tool partners) inside the range are
 *  carved out and stay visible. Refuses ranges that would split a tool call from its result at the edges. */
export function planFold(
	entries: readonly EntryRecord[],
	startRef: string,
	endRef: string,
	summary: string,
	knownProtected?: Map<string, string>,
	config?: ProtectionConfig,
): FoldPlan {
	const a = refToIndex(startRef);
	const b = refToIndex(endRef);
	if (a === null) return { ok: false, error: `bad ref: ${startRef}` };
	if (b === null) return { ok: false, error: `bad ref: ${endRef}` };
	if (!summary.trim()) return { ok: false, error: "summary is empty" };
	const map = assignEntryRefs(entries);
	const lo = Math.min(a, b);
	const hi = Math.max(a, b);
	// P0a boundary snapping (#4521): a phantom END ref beyond the frontier clamps to the newest
	// ref instead of erroring (the model extrapolated past the transcript end); a phantom START
	// (as written) stays an error — checking `a`, not `lo`, so a reversed header like
	// m00099–m00001 cannot smuggle a phantom start past the min/max normalization below.
	// The caller is told via snappedEnd.
	if (a > map.ordered.length) return { ok: false, error: `ref out of range: ${startRef}..${endRef} (valid refs: ${validRefRange(map.ordered.length)})` };
	const effectiveHi = Math.min(hi, map.ordered.length);
	const covered = map.ordered.slice(lo - 1, effectiveHi);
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
	const after = map.ordered[effectiveHi];
	if (after && after.model?.[0]?.role === "toolResult" && last.model?.at(-1)?.role === "assistant") {
		const afterRef = map.refOf.get(after.id);
		return { ok: false, error: `range ends at a tool call whose result follows (${endRef}); include the result${afterRef ? ` — end at ${afterRef} instead` : ""}` };
	}
	// Card 3 + CA2 carve (upstream hard-protection carve): protected entries inside the range stay
	// visible untouched; the rest folds as one fold across them. This gates NEW folds only: a fold
	// recorded before protection existed stays applied (decompress undoes it); rewriting history
	// here would break the never-rewrite-transcript rule.
	const protectedTools = knownProtected ?? protectedRefTools(entries, config);
	const coveredRefs = covered.map((e) => map.refOf.get(e.id)!);
	const coveredSet = new Set(coveredRefs);
	const kept = new Set(coveredRefs.filter((r) => protectedTools.has(r)));
	const coveredPos = new Map(coveredRefs.map((r, i) => [r, i]));
	// Pair-partner closure (entry-level): a folded entry must never orphan its tool partner.
	// If a call's entry is kept (protected, or outside the range) its result entry is kept too,
	// and vice versa — iterated to a fixpoint because one entry can hold many calls/results.
	const { results } = scanOccurrences(entries);
	for (let changed = true; changed; ) {
		changed = false;
		for (const r of results) {
			if (!r.call || r.call.ref === r.ref) continue;
			const callVisible = !coveredSet.has(r.call.ref) || kept.has(r.call.ref);
			const resultVisible = !coveredSet.has(r.ref) || kept.has(r.ref);
			if (callVisible && coveredSet.has(r.ref) && !kept.has(r.ref)) {
				kept.add(r.ref);
				changed = true;
			}
			if (resultVisible && coveredSet.has(r.call.ref) && !kept.has(r.call.ref)) {
				kept.add(r.call.ref);
				changed = true;
			}
			// Entries sandwiched between a visible call and its visible result stay kept too, so
			// the summary never lands between a kept toolCall and its toolResult.
			if (callVisible && resultVisible) {
				const ci = coveredPos.get(r.call.ref);
				const ri = coveredPos.get(r.ref);
				if (ci !== undefined && ri !== undefined && ri > ci + 1) {
					for (let i = ci + 1; i < ri; i++) {
						const mid = coveredRefs[i]!;
						if (!kept.has(mid)) {
							kept.add(mid);
							changed = true;
						}
					}
				}
			}
		}
	}
	const folded = covered.filter((e) => !kept.has(map.refOf.get(e.id)!));
	if (folded.length === 0) {
		const firstKept = coveredRefs.find((r) => protectedTools.has(r));
		const tool = firstKept ? protectedTools.get(firstKept) : undefined;
		const range = `${refs0(covered, map)}–${refs1(covered, map)}`;
		return {
			ok: false,
			error: firstKept && tool
				? `range ${range} has no foldable entries — protected ${firstKept} (${tool} exchange) and its tool partners stay visible; protected exchanges cannot be folded, so choose a range with foldable entries`
				: `range ${range} has no foldable entries — every entry is protected, paired with a visible or protected entry, or sandwiched between a kept tool pair`,
		};
	}
	// The model sees the range and how to restore it, so it can call decompress without being told the refs.
	// CA3 lean suffix (was ~157 chars/fold): range + restore hint survive, wording trimmed.
	// The `[billion-context] Folded X–Y ` marker is load-bearing: nudge.ts activeFolds regexes it.
	const cleanSummary = scrubLoneSurrogates(summary);
	const shown = `${cleanSummary}\n\n[billion-context] Folded ${refs0(folded, map)}–${refs1(folded, map)} (${folded.length} ${folded.length === 1 ? "entry" : "entries"}${foldSpanKeptNote(folded.map((e) => map.refOf.get(e.id)!))}) — decompress(ref: "${refs0(folded, map)}") restores; do not guess from the summary.`;
	const summaryMessage: Message = { role: "user", content: [{ type: "text", text: shown }], timestamp: Date.now() };
	// First folded entry carries the summary (upstream anchors at the earliest surviving folded
	// message); kept entries get no edit and stay visible verbatim between the folded ones.
	const edits: ContextEdit[] = [];
	let summaryPlaced = false;
	for (const entry of covered) {
		if (kept.has(map.refOf.get(entry.id)!)) continue;
		if (!summaryPlaced) {
			edits.push({ target: entry.id, action: "replace", messages: [summaryMessage] });
			summaryPlaced = true;
		} else {
			edits.push({ target: entry.id, action: "omit" });
		}
	}
	const refs = folded.map((e) => map.refOf.get(e.id)!);
	const data: FoldData = { startRef: refs[0]!, endRef: refs[refs.length - 1]!, summary: cleanSummary, refs };
	return { ok: true, refs, snappedEnd: effectiveHi < hi ? indexToRef(effectiveHi) : undefined, draft: { kind: FOLD_KIND, data: data as unknown as EntryDraft["data"], edits } };
}

/** Entries inside a fold's first–last folded span that the fold does NOT cover (carved/kept entries). */
export function foldSpanKeptCount(refs: readonly string[]): number {
	if (refs.length < 2) return 0;
	const lo = refToIndex(refs[0]!);
	const hi = refToIndex(refs.at(-1)!);
	if (lo === null || hi === null) return 0;
	return Math.max(0, hi - lo + 1 - refs.length);
}

/** Gap note for span lines (fold suffix, compress/decompress results): empty when the span has no carved gaps. */
export function foldSpanKeptNote(refs: readonly string[]): string {
	const kept = foldSpanKeptCount(refs);
	return kept > 0 ? `; ${kept} kept ${kept === 1 ? "entry" : "entries"} inside the span` : "";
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
