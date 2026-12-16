// Automatic folding pressure (BC7). Compaction is off when folding is on, so nothing else shrinks a long chat.
// Each request, the view is measured; when it is near the chat's context limit, a note is added to THAT request
// only (never stored), asking the model to compress. The note sits at the end, so the prompt prefix stays cache-safe.
// A ref-range note is added ONLY alongside a fold reminder or a nudge (when the model is already being asked to
// compress/decompress). Sending it on every request made it the model's latest "user" turn, so it answered the
// bookkeeping itself ("Noted — only m00001–…, and I'm not using compress/decompress") on each turn. The valid
// range is otherwise discoverable on demand via the acp_status tool and in compress/decompress results/errors.
// PORT: the kernel's nudge-text.ts has gentle and emergency voices with richer prompts; this is a short version.
// The size estimate is pi-ai's estimateContextTokens (see estimateTokens below) — the same estimator the chat-stats
// footer percentage uses — so the 80%/90% nudge levels fire at the percentage the user actually sees.
import { defineExtension, GenerationTask, hook } from "@earendil-works/pi-durable";
import type { Cursor, EntryRecord, HookApi } from "@earendil-works/pi-durable";
import type { Context } from "@earendil-works/chord/context";
import type { Message } from "@earendil-works/pi-ai";
import { estimateContextTokens } from "@earendil-works/pi-ai/utils/estimate";
import { assignEntryRefs, validRefRange } from "./refs.js";
import { FOLD_KIND } from "./folds.js";
import { statusOf, type ProtectionResolver } from "./tools.js";
import { formatRulesForPrompt, rulesState } from "./rules.js";

/** Every committed entry of the conversation, oldest first, read through the hook API (paged).
 *  The hook API defaults to newest-first; ascending is required so ref assignment and rule
 *  replay (adds before their removes) follow transcript order. */
export async function allEntriesVia(api: HookApi, context: Context): Promise<EntryRecord[]> {
	const out: EntryRecord[] = [];
	let cursor: Cursor | undefined;
	for (let i = 0; i < 10_000; i++) {
		const page = await api.entries({ order: "ascending" }, 500, cursor, context);
		out.push(...page.items);
		if (!page.next || page.items.length === 0) break;
		cursor = page.next;
	}
	return out;
}

/** The ref note, so the model knows which refs compress and decompress accept. */
export function refNoteText(validRange: string): string {
	return `Valid refs in this chat: ${validRange}. Use only these refs with compress and decompress.`;
}

export const GENTLE_AT = 0.8;
export const EMERGENCY_AT = 0.9;

/**
 * Token count of a request's messages, measured the same way the chat-stats footer percentage is:
 * anchored on the newest assistant message's provider-reported usage (input + cache + output, which
 * includes the system prompt and tool definitions), with pi-ai's content estimate (chars/3.5 per block)
 * for the messages after that anchor. Measured on live chats 2026-12-11 this matched the provider's
 * actual input tokens (1.00x in 11 of 12 sampled first-compress requests); the previous JSON-length/4
 * estimate ranged 0.69x-1.57x of actual, so nudges appeared to fire "early" against the footer %. The
 * JSON/4 count remains only as a fallback if the estimator itself throws — bookkeeping must never break
 * a request. With no usable usage anchor yet (e.g. the first request of a chat) pi-ai falls back to
 * summing the message contents, which omits the system prompt/tool definitions until the first response.
 */
/** Token estimate plus whether it is anchored on a real provider usage sample (P1a phantom-
 *  pressure hold: with no anchor the estimate omits system/tools and understates the true size,
 *  so emergency wording must not fire on it alone). */
export function anchoredEstimate(messages: readonly Message[]): { tokens: number; anchored: boolean } {
	try {
		const est = estimateContextTokens(messages);
		return { tokens: est.tokens, anchored: est.lastUsageIndex !== null };
	} catch {
		return { tokens: Math.ceil(JSON.stringify(messages).length / 4), anchored: false };
	}
}

export function estimateTokens(messages: readonly Message[]): number {
	return anchoredEstimate(messages).tokens;
}

export function nudgeText(
	estimate: number,
	limit: number,
	opts: { anchored?: boolean; sinceFoldEntries?: number; suggestion?: string } = {},
): string | undefined {
	const ratio = estimate / limit;
	const suggestion = opts.suggestion ? ` Suggested next fold: ${opts.suggestion}.` : "";
	if (ratio >= EMERGENCY_AT) {
		// P1a phantom-pressure hold: an unanchored estimate understates reality (no system/tools
		// counted yet), so it must not trigger the emergency voice — urgent but honest wording.
		if (opts.anchored === false)
			return `The context looks nearly full (estimated ${estimate} of ${limit} tokens, but there is no provider usage sample yet, so treat the size as approximate). Compress older ranges now with the compress tool, before answering.${suggestion}`;
		// P0b percent-free emergency voice (upstream #8153): counts invite parroting; the command stands alone.
		return `The context is nearly full. Compress older ranges now with the compress tool, before answering.${suggestion}`;
	}
	if (ratio >= GENTLE_AT) {
		// P1a cadence: a fold just landed — do not nag again until more conversation accrues.
		// (The emergency voice above is never suppressed by cadence.)
		if (opts.sinceFoldEntries !== undefined && opts.sinceFoldEntries < 5) return undefined;
		return `The context is filling up (about ${estimate} of ${limit} tokens). Consider compressing older, finished ranges with the compress tool.${suggestion}`;
	}
	return undefined;
}

/** Active folds visible in this request, found by their restore hint (the fold message text, see folds.ts). */
export function activeFolds(messages: readonly Message[]): { first: string; last: string }[] {
	const out: { first: string; last: string }[] = [];
	for (const m of messages) {
		if (m.role !== "user") continue;
		for (const b of m.content as any[]) {
			if (b?.type !== "text") continue;
			const hit = /\[billion-context\] Folded (m\d+)–(m\d+) /.exec(b.text ?? "");
			if (hit) out.push({ first: hit[1]!, last: hit[2]! });
		}
	}
	return out;
}

/** Newest folded ranges listed in the per-request note (upstream BLOCK_MAP_MAX_SHOWN=8; older
 *  ranges stay discoverable via their in-context summary markers and search_context). */
export const FOLD_LIST_MAX_SHOWN = 8;

/** The folded-range list text for the per-request note, capped at the newest ranges. */
export function formatFoldList(folds: readonly { first: string; last: string }[]): string {
	const shown = folds.length > FOLD_LIST_MAX_SHOWN ? folds.slice(-FOLD_LIST_MAX_SHOWN) : folds;
	const older = folds.length - shown.length;
	const list = shown.map((f) => `${f.first}–${f.last}`).join(", ");
	return older > 0 ? `…+${older} older · ${list}` : list;
}

export function billionContextHooks(contextLimit: (conversationId: number) => number | undefined, resolveProtection?: ProtectionResolver) {
	return [
		hook(GenerationTask, {
			beforeRequest: async (request, api, context) => {
				const parts: string[] = [];
				const entries = await allEntriesVia(api, context);
				const refs = assignEntryRefs(entries);
				const folds = activeFolds(request.messages);
				// The ref-range note is gated on a fold reminder or a compress nudge only (see below);
				// a rules-only note must never drag in ref bookkeeping.
				let foldOrNudge = false;
				if (folds.length) {
					foldOrNudge = true;
					const list = formatFoldList(folds);
					parts.push(
						`Folded ranges in this context: ${list}. If the user asks for the exact earlier wording, or you need a folded detail, call decompress with ref set to the first ref of that range before answering.`,
					);
				}
				const rules = rulesState(entries).rules;
				if (rules.length) parts.push(formatRulesForPrompt(rules));
				const limit = contextLimit(Number(api.conversationId));
				if (limit !== undefined && limit > 0) {
					const est = anchoredEstimate(request.messages);
					let sinceFoldEntries: number | undefined;
					for (const e of entries) {
						if (e.kind === FOLD_KIND) sinceFoldEntries = 0;
						else if (sinceFoldEntries !== undefined && e.model?.length && e.kind !== "pi.system") sinceFoldEntries++;
					}
					const sug = est.tokens / limit >= GENTLE_AT ? statusOf(entries, resolveProtection?.(Number(api.conversationId))).suggestedFold : undefined;
					const suggestion = sug ? `${sug.startRef}–${sug.endRef} (${sug.entries} entries, ~${sug.approxTokens} tokens)` : undefined;
					const text = nudgeText(est.tokens, limit, { anchored: est.anchored, sinceFoldEntries, suggestion });
					if (text !== undefined) {
						foldOrNudge = true;
						parts.push(text);
					}
				}
				if (parts.length === 0) return undefined;
				// Only now (a fold reminder or a nudge is present) is the ref range relevant to this request.
				if (foldOrNudge && refs.ordered.length > 0) parts.push(refNoteText(validRefRange(refs.ordered.length)));
				const note: Message = { role: "user", content: [{ type: "text", text: `[billion-context] ${parts.join(" ")}` }], timestamp: Date.now() };
				return { messages: [...request.messages, note] };
			},
		}),
	];
}
