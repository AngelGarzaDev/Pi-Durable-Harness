// Automatic folding pressure (BC7). Compaction is off when folding is on, so nothing else shrinks a long chat.
// Each request, the view is measured; when it is near the chat's context limit, a note is added to THAT request
// only (never stored), asking the model to compress. The note sits at the end, so the prompt prefix stays cache-safe.
// PORT: the kernel's nudge-text.ts has gentle and emergency voices with richer prompts; this is a short version.
import { defineExtension, GenerationTask, hook } from "@earendil-works/pi-durable";
import type { Message } from "@earendil-works/pi-ai";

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
			beforeRequest: async (request, api) => {
				const parts: string[] = [];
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
				const note: Message = { role: "user", content: [{ type: "text", text: `[billion-context] ${parts.join(" ")}` }], timestamp: Date.now() };
				return { messages: [...request.messages, note] };
			},
		}),
	];
}
