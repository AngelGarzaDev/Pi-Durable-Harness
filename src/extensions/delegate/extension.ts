// Pi Durable extension "delegate" (billion-context delegates port, D5; Phase 2 background runs):
// the `delegate` tool plus `delegate_wait`/`delegate_cancel` and the anchor+reporter tasks behind
// background runs. Installed for all chats in the harness; a chat only gets it when its per-chat
// switch is on (settings.json "delegates", on by default — see settings.ts and applySettings in harness.ts).
import { defineExtension } from "@earendil-works/pi-durable";
import { DELEGATION_GUIDANCE } from "./prompt.js";
import { DELEGATE_EXTENSION, createDelegateTools, type DelegateToolOptions } from "./tool.js";

export { CHILD_MAX_CONTINUATIONS, CONTINUE_MAX_TURNS, CONTINUE_TIMEOUT_MS, DELEGATE_CANCEL_TOOL_NAME, DELEGATE_CONTINUE_TOOL_NAME, DELEGATE_EXTENSION, DELEGATE_MAX_ANSWER_CHARS, DELEGATE_TOOL_NAME, DELEGATE_WAIT_TOOL_NAME, delegateOffStub } from "./tool.js";
export type { DelegateToolOptions } from "./tool.js";

/** Install a pre-built delegate bundle (so the caller keeps its limiter counts, e.g. harness.ts). */
export function delegateExtensionFromBundle(bundle: ReturnType<typeof createDelegateTools>) {
	return defineExtension({
		name: DELEGATE_EXTENSION,
		tools: bundle.tools,
		tasks: bundle.tasks,
		sections: [{ key: "delegation", render: () => DELEGATION_GUIDANCE }],
	});
}

export function delegateExtension(options: DelegateToolOptions = {}) {
	return delegateExtensionFromBundle(createDelegateTools(options));
}
