// Pi Durable extension "billion-context" (port of billion-context folding, see docs/BILLION-CONTEXT-PORT.md).
// BC5: compress, decompress, acp_status tools. BC7: search_context and a per-request nudge (nudge.ts).
// Folds reach the model through Durable's context edits (BC4).
import { defineExtension, section } from "@earendil-works/pi-durable";
import { acpRuleTool, COMPRESS_TOOL_NAME, decompressTool, makeAcpStatusTool, makeCompressTool, type ProtectionResolver } from "./tools.js";
import { retrieveTool, searchTool } from "./search.js";
import { billionContextHooks, type EnforceOptions, type EnforcementRegistry } from "./nudge.js";
export { makeEnforcementRegistry, unlockEnforcement, type EnforcementRegistry } from "./nudge.js";
import { COMPRESS_EXCHANGE_KEEP_RECENT, type ProtectionConfig } from "./folds.js";

export const BILLION_CONTEXT_EXTENSION = "billion-context";

// P0b standing prompt (adapted from upstream compression-rules): rendered into the system prompt
// every request, cache-stable. The per-request nudge (nudge.ts) carries the transient pressure.
export function bcStandingPrompt(config?: ProtectionConfig): string {
	const rawKeep = config?.compressKeepRecent;
	const keep = typeof rawKeep === "number" && Number.isFinite(rawKeep) ? Math.min(1000, Math.max(0, Math.floor(rawKeep))) : COMPRESS_EXCHANGE_KEEP_RECENT;
	const extraAlways = config?.protectedTools?.filter(Boolean) ?? [];
	const extraLatest = config?.protectedLatestTools?.filter(Boolean) ?? [];
	const compressAlways = extraAlways.includes(COMPRESS_TOOL_NAME);
	const protectedText =
		(compressAlways
			? `acp_rule and compress exchanges cannot be folded`
			: keep > 0
				? `acp_rule exchanges and the newest ${keep} compress exchanges cannot be folded`
				: `acp_rule exchanges cannot be folded`) +
		(extraAlways.length ? `, and ${extraAlways.join(", ")} exchanges never age out of protection` : "") +
		(extraLatest.length && keep > 0 ? `; the newest ${keep} ${extraLatest.join(", ")} exchanges are also protected` : "") +
		(config?.turnAligned ? "; user turn anchors also stay verbatim" : "") +
		(compressAlways ? "." : keep > 0 ? "; older compress exchanges can." : "; compress exchanges can be folded.");
	return [
		"You fold this conversation with the billion-context tools (compress, decompress, search_context, acp_status, acp_rule, acp_retrieve). Large tool results may be elided in a request with a placeholder naming their ref; call acp_retrieve(ref) to read one back.",
		"When context fills, compress finished ranges with ONE compress call holding several blocks: each block is a header line 'm00001–m00120 topic' followed by that range's summary as one plain string.",
		"Check the harvest line in compress results and the pending/summary-mass meters in acp_status; if T1 harvest stalls and acp_status offers consolidation, refold accumulated summaries into one tier-2 summary instead of folding more scraps.",
		"Summaries must be self-contained: preserve decisions, user instructions (quote key wording verbatim), file paths, ids, error strings, and open threads; say what was done and what remains. Do not merely mention that a topic came up.",
		"Use only refs in the valid range (acp_status shows it; messages may carry <acp ref=\"...\"/> tags). Never invent or extrapolate refs, except that a compress end ref past the newest ref snaps to it.",
		`A range must not START at a tool-result ref and must not END at a tool-call ref whose result follows. ${protectedText} Protected entries inside a range are carved out automatically, and re-submitting an already-folded range with the same summary is a safe no-op (a changed summary refolds it); a failed compress exchange is foldable.`,
		"Use decompress to restore exact earlier wording and search_context to find folded material (originals stay in the transcript). Prefer one well-planned compress call over many retries.",
	].join("\n");
}

export const BC_STANDING_PROMPT = bcStandingPrompt();

export interface BillionContextOptions {
	/** The chat's context limit in tokens, for the automatic nudge. Undefined means no nudge. */
	contextLimit?: (conversationId: number) => number | undefined;
	/** Per-chat protection config resolver (P1b). Undefined means shipped defaults. */
	protection?: ProtectionResolver;
	/** Last-resort harness compaction at the enforcement grace limit (CONTEXT-ENFORCE). */
	onEnforceFallback?: EnforceOptions["onEnforceFallback"];
	/** Shared enforcement registry (TOOL-LOSS Cards 2-3): locked-state read/unlock for the server. Undefined creates a private one inside the hooks. */
	enforcement?: EnforcementRegistry;
}

export function billionContextExtension(options: BillionContextOptions = {}) {
	return defineExtension({
		name: BILLION_CONTEXT_EXTENSION,
		tools: [makeCompressTool(options.protection), decompressTool, makeAcpStatusTool(options.protection, options.contextLimit), acpRuleTool, searchTool, retrieveTool],
		sections: [section(BILLION_CONTEXT_EXTENSION, (input) => bcStandingPrompt(options.protection?.(Number(input.conversationId))))],
		hooks: billionContextHooks(options.contextLimit ?? (() => undefined), options.protection, { onEnforceFallback: options.onEnforceFallback, registry: options.enforcement }),
	});
}

/** Removing this stub from a conversation switches the extension off there (same pattern as mcpStub). */
export function billionContextOffStub() {
	return defineExtension({ name: BILLION_CONTEXT_EXTENSION, tools: [] });
}
