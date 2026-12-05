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

export function billionContextHooks(contextLimit: (conversationId: number) => number | undefined) {
	return [
		hook(GenerationTask, {
			beforeRequest: async (request, api) => {
				const limit = contextLimit(Number(api.conversationId));
				if (limit === undefined || limit <= 0) return undefined;
				const text = nudgeText(estimateTokens(request.messages), limit);
				if (text === undefined) return undefined;
				const note: Message = { role: "user", content: [{ type: "text", text: `[billion-context] ${text}` }], timestamp: Date.now() };
				return { messages: [...request.messages, note] };
			},
		}),
	];
}
