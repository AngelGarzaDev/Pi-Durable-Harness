import type { Provider } from "@earendil-works/pi-ai/models";

// Anthropic message threads (beta): after the first request, pi-ai sends only the new messages plus the id of the
// previous reply, and the server keeps the conversation, system prompt and tools. Only the create request carries
// `tools`; a continue omits them (pi-ai: prepareThreadRequest). pi-ai falls back to a new thread when the transcript
// prefix, `system`, `tools` or other fixed fields change, and when the server says the thread is gone.
// On by default. Set PI_MESSAGE_THREADS=off to send the full history on every request (rollback).
export function messageThreadsEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
	return env.PI_MESSAGE_THREADS?.trim().toLowerCase() !== "off";
}

/** Returns the provider unchanged when threads are enabled; otherwise turns them off for every model it serves. */
export function withMessageThreadsSetting<T extends Provider<"anthropic-messages">>(base: T, enabled: boolean): T {
	if (enabled) return base;
	const disable = <M extends { compat?: object }>(model: M): M => ({ ...model, compat: { ...model.compat, supportsMessageThreads: false } });
	return {
		...base,
		stream: (model, ctx, options) => base.stream(disable(model), ctx, options),
		streamSimple: (model, ctx, options) => base.streamSimple(disable(model), ctx, options),
	};
}

type Message = { role: string; content?: unknown };
const isThinking = (block: unknown) => {
	const type = (block as { type?: string } | null)?.type;
	return type === "thinking" || type === "redacted_thinking";
};

/**
 * Anthropic signs thinking blocks against the system prompt and tool list they were made under. After a tool or
 * system change (a later system message in the transcript), those blocks fail with HTTP 400 "Invalid `signature` in
 * `thinking` block ... bound to a different conversation", and every later request fails too. Dropping the thinking
 * blocks from assistant messages before the last system message avoids that. Stateless, so it also holds after a restart.
 * Returns the same array when nothing needs to change.
 */
export function dropThinkingBeforeToolChange<T extends Message>(messages: T[]): T[] {
	const lastSystem = messages.map((m) => m.role).lastIndexOf("system");
	const systemCount = messages.filter((m) => m.role === "system").length;
	if (systemCount < 2 || lastSystem < 0) return messages;
	let changed = false;
	const out = messages.map((m, i) => {
		if (i >= lastSystem || m.role !== "assistant" || !Array.isArray(m.content) || !m.content.some(isThinking)) return m;
		changed = true;
		return { ...m, content: m.content.filter((b) => !isThinking(b)) };
	});
	return changed ? out : messages;
}

/** Applies dropThinkingBeforeToolChange to every request the provider sends. */
export function withToolChangeThinkingGuard<T extends Provider<"anthropic-messages">>(base: T): T {
	const guard = (ctx: { messages: Message[] }) => ({ ...ctx, messages: dropThinkingBeforeToolChange(ctx.messages) });
	return {
		...base,
		stream: (model, ctx, options) => base.stream(model, guard(ctx as never) as never, options),
		streamSimple: (model, ctx, options) => base.streamSimple(model, guard(ctx as never) as never, options),
	};
}
