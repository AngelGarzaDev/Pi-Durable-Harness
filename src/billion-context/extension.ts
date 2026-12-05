// Pi Durable extension "billion-context" (port of billion-context folding, see docs/BILLION-CONTEXT-PORT.md).
// BC3: the shell only. Tools, the fold document and the request view arrive in BC4-BC5.
import { defineExtension } from "@earendil-works/pi-durable";

export const BILLION_CONTEXT_EXTENSION = "billion-context";

export function billionContextExtension() {
	return defineExtension({ name: BILLION_CONTEXT_EXTENSION, tools: [] });
}

/** Removing this stub from a conversation switches the extension off there (same pattern as mcpStub). */
export function billionContextOffStub() {
	return defineExtension({ name: BILLION_CONTEXT_EXTENSION, tools: [] });
}
