// Pi Durable extension "billion-context" (port of billion-context folding, see docs/BILLION-CONTEXT-PORT.md).
// BC5: compress, decompress, acp_status tools. BC7: search_context and a per-request nudge (nudge.ts).
// Folds reach the model through Durable's context edits (BC4).
import { defineExtension, section } from "@earendil-works/pi-durable";
import { acpRuleTool, acpStatusTool, compressTool, decompressTool } from "./tools.js";
import { searchTool } from "./search.js";
import { billionContextHooks } from "./nudge.js";

export const BILLION_CONTEXT_EXTENSION = "billion-context";

// P0b standing prompt (adapted from upstream compression-rules): rendered into the system prompt
// every request, cache-stable. The per-request nudge (nudge.ts) carries the transient pressure.
export const BC_STANDING_PROMPT = [
	"You fold this conversation with the billion-context tools (compress, decompress, search_context, acp_status, acp_rule).",
	"When context fills, compress finished ranges with ONE compress call holding several blocks: each block is a header line 'm00001–m00120 topic' followed by that range's summary as one plain string.",
	"Summaries must be self-contained: preserve decisions, user instructions (quote key wording verbatim), file paths, ids, error strings, and open threads; say what was done and what remains. Do not merely mention that a topic came up.",
	"Use only refs in the valid range (acp_status shows it; messages may carry <acp ref=\"...\"/> tags). Never invent or extrapolate refs.",
	"A range must not START at a tool-result ref and must not END at a tool-call ref whose result follows. The newest 3 compress exchanges and acp_rule exchanges cannot be folded; older compress exchanges can. Protected entries inside a range are carved out automatically, and re-submitting an already-folded range is a safe no-op.",
	"Use decompress to restore exact earlier wording and search_context to find folded material (originals stay in the transcript). Prefer one well-planned compress call over many retries.",
].join("\n");

export interface BillionContextOptions {
	/** The chat's context limit in tokens, for the automatic nudge. Undefined means no nudge. */
	contextLimit?: (conversationId: number) => number | undefined;
}

export function billionContextExtension(options: BillionContextOptions = {}) {
	return defineExtension({
		name: BILLION_CONTEXT_EXTENSION,
		tools: [compressTool, decompressTool, acpStatusTool, acpRuleTool, searchTool],
		sections: [section(BILLION_CONTEXT_EXTENSION, () => BC_STANDING_PROMPT)],
		hooks: billionContextHooks(options.contextLimit ?? (() => undefined)),
	});
}

/** Removing this stub from a conversation switches the extension off there (same pattern as mcpStub). */
export function billionContextOffStub() {
	return defineExtension({ name: BILLION_CONTEXT_EXTENSION, tools: [] });
}
