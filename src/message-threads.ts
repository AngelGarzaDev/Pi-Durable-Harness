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
