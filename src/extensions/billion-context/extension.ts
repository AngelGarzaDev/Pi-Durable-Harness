// Pi Durable extension "billion-context" (port of billion-context folding, see docs/BILLION-CONTEXT-PORT.md).
// BC5: compress, decompress, acp_status tools. BC7: search_context and a per-request nudge (nudge.ts).
// Folds reach the model through Durable's context edits (BC4).
import { defineExtension } from "@earendil-works/pi-durable";
import { acpRuleTool, acpStatusTool, compressTool, decompressTool } from "./tools.js";
import { searchTool } from "./search.js";
import { billionContextHooks } from "./nudge.js";

export const BILLION_CONTEXT_EXTENSION = "billion-context";

export interface BillionContextOptions {
	/** The chat's context limit in tokens, for the automatic nudge. Undefined means no nudge. */
	contextLimit?: (conversationId: number) => number | undefined;
}

export function billionContextExtension(options: BillionContextOptions = {}) {
	return defineExtension({
		name: BILLION_CONTEXT_EXTENSION,
		tools: [compressTool, decompressTool, acpStatusTool, acpRuleTool, searchTool],
		hooks: billionContextHooks(options.contextLimit ?? (() => undefined)),
	});
}

/** Removing this stub from a conversation switches the extension off there (same pattern as mcpStub). */
export function billionContextOffStub() {
	return defineExtension({ name: BILLION_CONTEXT_EXTENSION, tools: [] });
}
