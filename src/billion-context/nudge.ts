// Automatic folding pressure (BC7). Compaction is off when folding is on, so nothing else shrinks a long chat.
// Each request, the view is measured; when it is near the chat's context limit, a note is added to THAT request
// only (never stored), asking the model to compress. The note sits at the end, so the prompt prefix stays cache-safe.
// A ref-range note is added ONLY alongside a fold reminder or a nudge (when the model is already being asked to
// compress/decompress). Sending it on every request made it the model's latest "user" turn, so it answered the
// bookkeeping itself ("Noted — only m00001–…, and I'm not using compress/decompress") on each turn. The valid
// range is otherwise discoverable on demand via the acp_status tool and in compress/decompress results/errors.
// PORT: the kernel's nudge-text.ts has gentle and emergency voices with richer prompts; this is a short version.
import { defineExtension, GenerationTask, hook } from "@earendil-works/pi-durable";
import type { Cursor, EntryRecord, HookApi } from "@earendil-works/pi-durable";
import type { Context } from "@earendil-works/chord/context";
import type { Message } from "@earendil-works/pi-ai";
import { assignEntryRefs, validRefRange } from "./refs.js";

/** Every committed entry of the conversation, read through the hook API (paged). */
export async function allEntriesVia(api: HookApi, context: Context): Promise<EntryRecord[]> {
	const out: EntryRecord[] = [];
	let cursor: Cursor | undefined;
	for (let i = 0; i < 10_000; i++) {
		const page = await api.entries({}, 500, cursor, context);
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

export const GENTLE_AT = 0.6;
export const EMERGENCY_AT = 0.85;

/** Rough token count: characters of the serialised messages / 4 (no tokenizer is available offline). */
export function estimateTokens(messages: readonly Message[]): number {
	return Math.ceil(JSON.stringify(messages).length / 4);
}

export function nudgeText(estimate: number, limit: number): string | undefined {
	const ratio = estimate / limit;
	if (ratio >= EMERGENCY_AT)
		return `The context is nearly full (about ${estimate} of ${limit} tokens). Compress older ranges now with the compress tool, before answering.`;
	if (ratio >= GENTLE_AT)
		return `The context is filling up (about ${estimate} of ${limit} tokens). Consider compressing older, finished ranges with the compress tool.`;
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

export function billionContextHooks(contextLimit: (conversationId: number) => number | undefined) {
	return [
		hook(GenerationTask, {
			beforeRequest: async (request, api, context) => {
				const parts: string[] = [];
				const refs = assignEntryRefs(await allEntriesVia(api, context));
				const folds = activeFolds(request.messages);
				if (folds.length) {
					const list = folds.map((f) => `${f.first}–${f.last}`).join(", ");
					parts.push(
						`Folded ranges in this context: ${list}. If the user asks for the exact earlier wording, or you need a folded detail, call decompress with ref set to the first ref of that range before answering.`,
					);
				}
				const limit = contextLimit(Number(api.conversationId));
				if (limit !== undefined && limit > 0) {
					const text = nudgeText(estimateTokens(request.messages), limit);
					if (text !== undefined) parts.push(text);
				}
				if (parts.length === 0) return undefined;
				// Only now (a fold reminder or a nudge is present) is the ref range relevant to this request.
				if (refs.ordered.length > 0) parts.push(refNoteText(validRefRange(refs.ordered.length)));
				const note: Message = { role: "user", content: [{ type: "text", text: `[billion-context] ${parts.join(" ")}` }], timestamp: Date.now() };
				return { messages: [...request.messages, note] };
			},
		}),
	];
}
