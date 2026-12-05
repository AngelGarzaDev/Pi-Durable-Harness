// Pi Durable extension "billion-context" (port of billion-context folding, see docs/BILLION-CONTEXT-PORT.md).
// BC5: compress, decompress and acp_status tools. Folds reach the model through Durable's context edits (BC4).
import { defineExtension } from "@earendil-works/pi-durable";
import { acpStatusTool, compressTool, decompressTool } from "./tools.js";

export const BILLION_CONTEXT_EXTENSION = "billion-context";

export function billionContextExtension() {
	return defineExtension({ name: BILLION_CONTEXT_EXTENSION, tools: [compressTool, decompressTool, acpStatusTool] });
}

/** Removing this stub from a conversation switches the extension off there (same pattern as mcpStub). */
export function billionContextOffStub() {
	return defineExtension({ name: BILLION_CONTEXT_EXTENSION, tools: [] });
}
