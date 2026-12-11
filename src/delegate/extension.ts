// Pi Durable extension "delegate" (billion-context delegates port, D5): the `delegate` tool.
// Installed for all chats in the harness; a chat only gets it when its per-chat switch is on
// (settings.json "delegates", on by default — see settings.ts and applySettings in harness.ts).
import { defineExtension } from "@earendil-works/pi-durable";
import { DELEGATION_GUIDANCE } from "./prompt.js";
import { DELEGATE_EXTENSION, createDelegateTool, type DelegateToolOptions } from "./tool.js";

export { DELEGATE_EXTENSION, DELEGATE_MAX_ANSWER_CHARS, DELEGATE_TOOL_NAME, delegateOffStub } from "./tool.js";
export type { DelegateToolOptions } from "./tool.js";

export function delegateExtension(options: DelegateToolOptions = {}) {
	return defineExtension({
		name: DELEGATE_EXTENSION,
		tools: [createDelegateTool(options)],
		sections: [{ key: "delegation", render: () => DELEGATION_GUIDANCE }],
	});
}
