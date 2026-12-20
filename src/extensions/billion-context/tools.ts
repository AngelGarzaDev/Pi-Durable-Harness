// billion-context tools for Pi Durable: compress, decompress, acp_status (BC5).
// Ported from billion-context (acp-kernel) compress-tools.ts, MIT, https://github.com/ranxianglei/billion-context
// PORT: folds are Durable entries with edits (folds.ts). Decompress writes a later "bc.unfold" entry whose edits
// restore the originals: Durable keeps one edit per target, the last one in the transcript wins, so earlier
// folds are never rewritten. Everything runs inside one commit (tx), so refs and folds are read consistently.
import { defineTool, type ContextEdit, type EntryDraft, type EntryRecord, type ConversationId, type Tx } from "@earendil-works/pi-durable";
import { obj, opt, str } from "@earendil-works/pi-schema";
import { assignEntryRefs, refToIndex, validRefRange } from "./refs.js";
import { COMPRESS_EXCHANGE_KEEP_RECENT, FOLD_KIND, foldSpanKeptNote, planFold, protectedRefTools, protectedRefs, type FoldData, type ProtectionConfig } from "./folds.js";

/** Per-chat protection config resolver (P1b): the extension/harness supply BillionContextSettings.configFor. */
export type ProtectionResolver = (conversationId: number) => ProtectionConfig | undefined;
import { MAX_RULES, RULE_KIND, RULE_REMOVE_KIND, formatRulesForPrompt, rulesState, validateRuleText } from "./rules.js";
import { parseCompressArgs } from "./parse-compress-input.js";
import { estimateContextTokens } from "@earendil-works/pi-ai/utils/estimate";
import type { Message } from "@earendil-works/pi-ai";

/** Automatic compress-nudge thresholds (fraction of the chat's context limit): gentle at 80%,
 *  emergency at 90%. Owned here so `acp_status` can report them without a tools↔nudge import
 *  cycle; `nudge.ts` re-exports both (existing imports unchanged). */
export const GENTLE_AT = 0.8;
export const EMERGENCY_AT = 0.9;

export const COMPRESS_TOOL_NAME = "compress";
export const DECOMPRESS_TOOL_NAME = "decompress";
export const ACP_STATUS_TOOL_NAME = "acp_status";
export const ACP_RULE_TOOL_NAME = "acp_rule";
export const UNFOLD_KIND = "bc.unfold";
const SCAN_PAGE = 500;

export type UnfoldData = { fold: string; refs: string[] };

/** Every transcript entry, oldest first (reads through the commit's transaction). */
export async function allEntries(tx: Tx, conversationId: ConversationId): Promise<EntryRecord[]> {
	const out: EntryRecord[] = [];
	let cursor: Awaited<ReturnType<Tx["scanEntries"]>>["next"];
	for (;;) {
		const page = await tx.scanEntries({ conversationId, order: "ascending" }, SCAN_PAGE, cursor);
		out.push(...page.items);
		if (!page.next || page.items.length === 0) return out;
		cursor = page.next;
	}
}

/** Folds still in force, replayed in transcript order: a fold dies when an unfold entry names it, and is
 *  superseded (P1d) when a later fold contains every ref it folded — Durable keeps the last edit per
 *  target, so the later fold's edits already bury the earlier summaries; listing the earlier fold as
 *  active would double-count its refs and misdirect decompress. Dead folds never reactivate:
 *  decompressing the superseding fold restores the originals through its own unfold edits and leaves the
 *  superseded fold buried. Partial containment does not supersede (compress refuses to create partial
 *  overlaps; this is only the read-side mirror for hand-made transcripts). */
export function activeFolds(entries: readonly EntryRecord[]): { id: string; data: FoldData }[] {
	const active: { id: string; data: FoldData }[] = [];
	for (const e of entries) {
		if (e.kind === UNFOLD_KIND && e.data) {
			const foldId = (e.data as unknown as UnfoldData).fold;
			const at = active.findIndex((f) => f.id === foldId);
			if (at >= 0) active.splice(at, 1);
			continue;
		}
		if (e.kind !== FOLD_KIND || !e.data) continue;
		const fold = { id: String(e.id), data: e.data as unknown as FoldData };
		const refs = new Set(fold.data.refs ?? []);
		for (let i = active.length - 1; i >= 0; i--) {
			const earlierRefs = active[i]!.data.refs ?? [];
			if (earlierRefs.length > 0 && earlierRefs.every((r) => refs.has(r))) active.splice(i, 1);
		}
		active.push(fold);
	}
	return active;
}

export type SuggestedFold = { startRef: string; endRef: string; entries: number; approxTokens: number };

export type StatusSummary = {
	modelEntries: number;
	lastRef: string | undefined;
	validRange: string;
	folds: number;
	foldedRefs: number;
	/** BC13: first ref not covered by an active fold (where the next fold can start). */
	firstUnfoldedRef: string | undefined;
	/** BC13: newest tool-result ref (a valid end for a fold range). */
	newestToolResultRef: string | undefined;
	/** Card 3: refs holding a protected exchange (acp_rule always; newest 3 compress). */
	protectedCount: number;
	/** Card 2: active acp_rule rules. */
	ruleCount: number;
	/** P1a: largest foldable unfolded run (the recommendation acp_status/nudge surface). */
	suggestedFold: SuggestedFold | undefined;
};

/** P1a recommendation: the unfolded, unprotected run worth the most tokens, boundary-trimmed
 *  (never starts at a tool result, never ends at a tool call whose result follows), at least 2
 *  entries. Token sizes are the JSON/4 estimate, for ranking only. */
export function suggestFold(
	ordered: readonly EntryRecord[],
	refs: ReturnType<typeof assignEntryRefs>,
	foldedRefs: ReadonlySet<string>,
	protectedSet: ReadonlySet<string>,
): SuggestedFold | undefined {
	const role0 = (e: EntryRecord) => e.model?.[0]?.role;
	const roleLast = (e: EntryRecord) => e.model?.at(-1)?.role;
	let best: SuggestedFold | undefined;
	let i = 0;
	while (i < ordered.length) {
		const r0 = refs.refOf.get(ordered[i]!.id)!;
		if (foldedRefs.has(r0) || protectedSet.has(r0)) {
			i++;
			continue;
		}
		let s = i;
		while (i < ordered.length) {
			const r = refs.refOf.get(ordered[i]!.id)!;
			if (foldedRefs.has(r) || protectedSet.has(r)) break;
			i++;
		}
		let e = i - 1;
		while (s <= e && role0(ordered[s]!) === "toolResult") s++;
		while (s <= e && e + 1 < ordered.length && role0(ordered[e + 1]!) === "toolResult" && roleLast(ordered[e]!) === "assistant") e--;
		const count = e - s + 1;
		if (count >= 2) {
			let approxTokens = 0;
			for (let j = s; j <= e; j++) approxTokens += Math.ceil(JSON.stringify(ordered[j]!.model ?? "").length / 4);
			const cand: SuggestedFold = { startRef: refs.refOf.get(ordered[s]!.id)!, endRef: refs.refOf.get(ordered[e]!.id)!, entries: count, approxTokens };
			if (!best || cand.approxTokens > best.approxTokens) best = cand;
		}
	}
	return best;
}

export function statusOf(entries: readonly EntryRecord[], protection?: ProtectionConfig): StatusSummary {
	const refs = assignEntryRefs(entries);
	const folds = activeFolds(entries);
	const foldedRefs = new Set(folds.flatMap((f) => f.data.refs));
	const foldSpans = folds.map((f) => [refToIndex(f.data.refs[0]!), refToIndex(f.data.refs.at(-1)!)] as const);
	const last = refs.ordered.at(-1);
	const firstUnfolded = refs.ordered.find((e) => {
		const r = refs.refOf.get(e.id)!;
		if (foldedRefs.has(r)) return false;
		const idx = refToIndex(r);
		// Carved protected gaps inside a fold span are visible but not a fold frontier.
		return idx === null || !foldSpans.some(([lo, hi]) => lo !== null && hi !== null && idx >= lo && idx <= hi);
	});
	const newestResult = [...refs.ordered].reverse().find((e) => e.model?.[0]?.role === "toolResult");
	const protectedSet = protectedRefs(entries, protection);
	const suggestedFold = suggestFold(refs.ordered, refs, foldedRefs, protectedSet);
	return {
		modelEntries: refs.ordered.length,
		lastRef: last ? refs.refOf.get(last.id) : undefined,
		validRange: validRefRange(refs.ordered.length),
		folds: folds.length,
		foldedRefs: foldedRefs.size,
		firstUnfoldedRef: firstUnfolded ? refs.refOf.get(firstUnfolded.id) : undefined,
		newestToolResultRef: newestResult ? refs.refOf.get(newestResult.id) : undefined,
		protectedCount: protectedSet.size,
		suggestedFold,
		ruleCount: rulesState(entries).rules.length,
	};
}

function text(t: string, isError = false) {
	return { output: [{ type: "text" as const, text: t }], isError };
}

export function makeCompressTool(resolveProtection?: ProtectionResolver) {
	return defineTool({
	name: COMPRESS_TOOL_NAME,
	description:
		"Replace consumed conversation ranges with self-contained summaries you write, identified by their refs. " +
		"content = ONE plain string holding ALL ranges: each block starts with a header line 'm00150–m00220 optional topic', then that block's summary. " +
		"Several blocks in one call are fine. The originals stay in the transcript and decompress can restore them. " +
		"Call acp_status first if you need the valid ref range; a phantom start ref is reported per-block (the call errors only if nothing folds and it is not no-op-only). " +
		"Boundaries: a range must not START at a tool-result ref and must not END at a tool-call ref whose result follows — start the next block at the following tool call. There is no maximum ref-span (content is capped at 200,000 chars), and an end ref past the newest ref snaps to it. A boundary error usually names a candidate ref to use instead. Ranges may include acp_rule entries and entries from the newest compress exchanges: those entries, their tool partners, and any entries between a kept pair are carved out and stay visible, and the rest of the range folds. Older compress exchanges fold like ordinary ones, and a failed compress exchange is foldable too (per-chat protection can add tools, change that newest window, or pin turn anchors; acp_status reports the protected count). " +
		"Refolding: a range that fully contains an earlier fold supersedes it with your new distilled summary (tiers); a range that only partially overlaps a fold is skipped on its planned refs — if every planned ref is already folded that is a no-op success even with a new summary; otherwise include the whole fold or decompress it first. Resubmitting exactly the same refs and summary for one fold is also a no-op.",
	parameters: obj({ content: str({ minLength: 1, maxLength: 200000 }) }),
	async execute(args, api, context) {
		const parsed = parseCompressArgs({ content: args.content });
		// BC13: surface the parser's per-entry reasons. Discarding them here was the 2026-12-10
		// boundary bug's core: 50+ retries all died with the same generic kind and no hint what
		// was actually wrong, each retry growing the context it meant to relieve.
		const dropped = (parsed.diagnostics.invalidReasons ?? []).map((r) => `dropped ${r}`);
		if (parsed.ranges.length === 0)
			return text(
				`No valid ranges (${parsed.diagnostics.kind})${dropped.length ? `: ${dropped.join("; ")}` : ""}. Use: m00150–m00220 topic, then the summary on the next line.`,
				true,
			);
		const conversationId = api.conversationId;
		const result = await api.commit(async (tx) => {
			const entries = await allEntries(tx, conversationId);
			const refs = assignEntryRefs(entries);
			const active = activeFolds(entries);
			const alreadyFolded = new Set(active.flatMap((f) => f.data.refs));
			const batch = new Set<string>();
			const drafts: EntryDraft[] = [];
			const lines: string[] = [];
			let noop = 0;
			let errors = 0;
			// Protection scan computed once per call, not once per range (planFold's optional arg).
			const protection = resolveProtection?.(Number(conversationId));
			const knownProtected = protectedRefTools(entries, protection);
			for (const range of parsed.ranges) {
				const plan = planFold(entries, range.startRef, range.endRef, range.summary, knownProtected, protection);
				if (!plan.ok) {
					// P0a: a protected-only range is a no-op (nothing to do), not a failure — the
					// model resubmitting it learns "already handled" instead of retrying differently.
					if (plan.error.includes("no foldable entries")) noop++;
					else errors++;
					lines.push(`skipped ${range.startRef}–${range.endRef}: ${plan.error}`);
					continue;
				}
				const planSet = new Set(plan.refs);
				const batchClash = plan.refs.find((r) => batch.has(r));
				if (batchClash) {
					errors++;
					lines.push(`skipped ${range.startRef}–${range.endRef}: ${batchClash} is already folded in this call`);
					continue;
				}
				// P1d refold containment: a range may supersede earlier folds it fully contains (tier
				// distillation — the new fold's edits bury the old summaries, last edit per target wins).
				// A range that only partially overlaps a fold is skipped: folding half of a fold would
				// strand the other half under a summary that no longer describes it. Fully contained
				// partials where every planned ref is already folded stay no-op successes (P0a).
				const overlapped = active.filter((f) => f.data.refs.length > 0 && f.data.refs.some((r) => planSet.has(r)));
				const partial = overlapped.find((f) => !f.data.refs.every((r) => planSet.has(r)));
				if (partial) {
					if (plan.refs.every((r) => alreadyFolded.has(r))) noop++;
					else errors++;
					lines.push(`skipped ${range.startRef}–${range.endRef}: range partially overlaps fold ${partial.data.startRef}–${partial.data.endRef} — include the whole fold (refold) or decompress it first`);
					continue;
				}
				// Review fix (P0a vs P1d): an identical resubmit (same refs, same summary) of an active
				// fold is a no-op success, not a refold — that is the retry-livelock P0a exists to kill.
				// A changed summary over the same refs is a genuine refold (tier distillation).
				if (overlapped.length === 1) {
					const existing = overlapped[0]!;
					const sameRefs = existing.data.refs.length === plan.refs.length && existing.data.refs.every((r) => planSet.has(r));
					const sameSummary = (plan.draft.data as unknown as FoldData).summary === existing.data.summary;
					if (sameRefs && sameSummary) {
						noop++;
						lines.push(`skipped ${range.startRef}–${range.endRef}: identical to fold ${existing.data.startRef}–${existing.data.endRef} (no-op)`);
						continue;
					}
				}
				let tierLabel = "";
				if (overlapped.length > 0) {
					const data = plan.draft.data as unknown as FoldData;
					const tier = 1 + Math.max(...overlapped.map((f) => f.data.tier ?? 1));
					data.tier = tier;
					data.supersedes = overlapped.map((f) => f.id);
					tierLabel = ` (refold: supersedes ${overlapped.length} fold${overlapped.length === 1 ? "" : "s"}, tier ${tier})`;
				}
				plan.refs.forEach((r) => batch.add(r));
				drafts.push(plan.draft);
				lines.push(`folded ${plan.refs[0]}–${plan.refs.at(-1)} (${plan.refs.length} ${plan.refs.length === 1 ? "entry" : "entries"}${foldSpanKeptNote(plan.refs)})${tierLabel}${plan.snappedEnd ? ` (end ref snapped to ${plan.snappedEnd})` : ""}`);
			}
			for (const d of drafts) await tx.appendEntry(conversationId, d);
			return { folded: drafts.length, lines, noop, errors };
		}, context);
		const noopOnly = result.folded === 0 && result.noop > 0 && result.errors === 0;
		return text([...result.lines, ...dropped, noopOnly ? "Nothing new folded (no-op success): those ranges are already folded or protected-only; resubmitting is safe — fold unfolder ranges for new savings." : result.folded === 0 ? "Nothing folded." : ""].filter(Boolean).join("\n"), result.folded === 0 && !noopOnly);
	},
	});
}

export const compressTool = makeCompressTool();

export const decompressTool = defineTool({
	name: DECOMPRESS_TOOL_NAME,
	description:
		"Restore the originals of a folded range. ref is any folded ref or any ref between the fold's first and last folded refs, including carved kept entries inside the span (e.g. m00150), including a range that was later refolded (the newest fold holding it is restored; superseded summaries stay buried). Use search before decompressing to find the right ref. Call acp_status first if you need the valid ref range.",
	parameters: obj({ ref: str({ minLength: 2, maxLength: 12 }) }),
	async execute(args, api, context) {
		const conversationId = api.conversationId;
		const result = await api.commit(async (tx) => {
			const entries = await allEntries(tx, conversationId);
			const refs = assignEntryRefs(entries);
			const targetRef = args.ref.toLowerCase();
			const targetIdx = refToIndex(targetRef);
			const fold = activeFolds(entries).find((f) => {
				if (f.data.refs.includes(targetRef)) return true;
				// CA2 carved folds have gaps: any ref inside the span decompresses the fold.
				if (targetIdx === null) return false;
				const lo = refToIndex(f.data.refs[0]!);
				const hi = refToIndex(f.data.refs.at(-1)!);
				return lo !== null && hi !== null && targetIdx >= lo && targetIdx <= hi;
			});
			if (!fold) return { error: `${args.ref} is not inside an active fold.` };
			const edits: ContextEdit[] = [];
			for (const ref of fold.data.refs) {
				const original = refs.entryOf.get(ref);
				if (original?.model) edits.push({ target: original.id, action: "replace", messages: original.model });
			}
			const data: UnfoldData = { fold: fold.id, refs: fold.data.refs };
			await tx.appendEntry(conversationId, { kind: UNFOLD_KIND, data: data as unknown as EntryDraft["data"], edits });
			return { refs: fold.data.refs };
		}, context);
		if (result.error !== undefined) return text(result.error, true);
		return text(`Restored ${result.refs[0]}–${result.refs.at(-1)} (${result.refs.length} ${result.refs.length === 1 ? "entry" : "entries"}${foldSpanKeptNote(result.refs)}).`);
	},
});

export const acpRuleTool = defineTool({
	name: ACP_RULE_TOOL_NAME,
	description:
		"Manage persistent rules that are shown to you in every request. Pass text to add a rule, id to remove a rule, or neither to list the active rules. Rules have ids like rule1 and are never renumbered. Text is trimmed and must be 1–300 chars; at most 50 active rules; re-adding identical active text returns the existing id. Pass only one of text/id; removing an unknown id errors.",
	parameters: obj({ text: opt(str()), id: opt(str()) }),
	async execute(args, api, context) {
		const conversationId = api.conversationId;
		const result = await api.commit(async (tx) => {
			const entries = await allEntries(tx, conversationId);
			const state = rulesState(entries);
			const hasText = args.text !== undefined;
			const hasId = args.id !== undefined;
			if (hasText && hasId) return { text: "pass either text or id, not both", isError: true };
			if (!hasText && !hasId)
				return { text: state.rules.length ? formatRulesForPrompt(state.rules) : "No rules.", isError: false };
			if (hasId) {
				const id = (args.id ?? "").trim();
				if (!state.rules.some((r) => r.id === id)) return { text: `Unknown rule id: ${id}.`, isError: true };
				await tx.appendEntry(conversationId, { kind: RULE_REMOVE_KIND, data: { id } as unknown as EntryDraft["data"] });
				return { text: `Removed ${id}.`, isError: false };
			}
			const valid = validateRuleText(args.text ?? "");
			if (!valid.ok) return { text: valid.error, isError: true };
			// Dedupe before the limit: re-adding identical active text returns the existing id with no new entry.
			const existing = state.rules.find((r) => r.text === valid.text);
			if (existing) return { text: `Rule ${existing.id} already exists.`, isError: false };
			if (state.rules.length >= MAX_RULES)
				return { text: `Cannot add rule: already at the limit of ${MAX_RULES} active rules.`, isError: true };
			const id = `rule${state.nextId}`;
			await tx.appendEntry(conversationId, { kind: RULE_KIND, data: { id, text: valid.text } as unknown as EntryDraft["data"] });
			return { text: `Added ${id}: ${valid.text}`, isError: false };
		}, context);
		return text(result.text, result.isError);
	},
});

export function makeAcpStatusTool(resolveProtection?: ProtectionResolver, resolveContextLimit?: (conversationId: number) => number | undefined) {
	return defineTool({
	name: ACP_STATUS_TOOL_NAME,
	description: "Show how many transcript entries have refs, how many folds are active and refs are folded, the newest ref, the first unfolded ref outside fold spans, the newest tool-result ref, protected-ref and rule counts, when one exists a suggested next fold, the compress-nudge context limit, gentle/emergency thresholds and the current token estimate, the valid ref range, and a repeat of the compress boundary and end-snapping guidance.",
	parameters: obj({}),
	replay: "safe",
	async execute(_args, api, context) {
		const conversationId = api.conversationId;
		let estEntries: EntryRecord[] = [];
		const s = await api.commit(async (tx) => {
			estEntries = await allEntries(tx, conversationId);
			return statusOf(estEntries, resolveProtection?.(Number(conversationId)));
		}, context);
		// Nudge diagnostics (docs/bugs/billion-context-nudge-not-delivered.md): surface whether an
		// automatic compress nudge is due, disabled (no limit), or simply not yet at threshold.
		// The estimate runs over stored transcript messages, so it can diverge from the hook's
		// prepared-view measurement (fold edits applied, oversized results elided, system/tools
		// included) — worded as an approximation below; when anchored, pi-ai's usage-anchored
		// estimate matches the hook's trailing-segment math.
		let limit: number | undefined;
		let limitReadFailed = false;
		try { limit = resolveContextLimit?.(Number(conversationId)); } catch { limitReadFailed = true; }
		let nudgeTextPart: string;
		if (limit !== undefined && limit > 0) {
			const messages = estEntries.flatMap((e) => (e.model ?? []) as Message[]);
			let tokens: number;
			let anchored: boolean;
			try {
				const est = estimateContextTokens(messages);
				tokens = est.tokens;
				anchored = est.lastUsageIndex !== null;
			} catch {
				anchored = false;
				try { tokens = Math.ceil(JSON.stringify(messages).length / 4); } catch { tokens = 0; }
			}
			const pct = Math.round((tokens / limit) * 100);
			nudgeTextPart = ` Compress nudge: context limit ${limit} tokens — gentle at ${Math.round(GENTLE_AT * 100)}% (${Math.round(GENTLE_AT * limit)} tokens), emergency at ${Math.round(EMERGENCY_AT * 100)}% (${Math.round(EMERGENCY_AT * limit)} tokens); stored-transcript estimate ~${tokens} tokens (${pct}% of limit${anchored ? ", anchored on provider usage" : ", unanchored estimate"}; the live request view may differ after folds/elision) — automatic nudges fire past the gentle line (gentle pauses for a few entries right after a fold; emergency never pauses).`;
		} else if (limitReadFailed) {
			nudgeTextPart = " Compress nudge: context limit could not be read (resolver error) — automatic compress nudges may be disabled.";
		} else {
			nudgeTextPart = " Compress nudge: no context limit configured for this chat — automatic compress nudges are disabled.";
		}
		return text(
			`Entries with refs: ${s.modelEntries} (newest ${s.lastRef ?? "none"}). Valid refs in this chat: ${s.validRange}. Active folds: ${s.folds}, refs folded: ${s.foldedRefs}. ` +
				`First unfolded ref outside fold spans: ${s.firstUnfoldedRef ?? "none"}. Newest tool-result ref: ${s.newestToolResultRef ?? "none"}. ` +
				`Fold boundaries: a range must not start at a tool-result ref and must not end at a tool-call ref whose result follows — start the next block at the following tool call. There is no maximum ref-span (content is capped at 200,000 chars). An end ref past the newest ref snaps to it. ` +
				`Protected refs: ${s.protectedCount}. Active rules: ${s.ruleCount}.` + (s.suggestedFold ? ` Suggested next fold: ${s.suggestedFold.startRef}–${s.suggestedFold.endRef} (${s.suggestedFold.entries} entries, ~${s.suggestedFold.approxTokens} tokens) — fold it in one compress block when you next compress.` : "") + nudgeTextPart,
		);
	},
	});
}

export const acpStatusTool = makeAcpStatusTool();
