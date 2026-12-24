// Per-chat switch for the billion-context port (folding). On by default for every chat (user decision, 2026-12-05);
// a chat turns it off with { on: false }. Stored in the chat-state backend under "billionContext", keyed by conversation id.
import type { ChatStateBackend } from "../../chats/chat-state-db.js";
import { sharedChatStateBackend } from "../../chats/chat-state-shared.js";

export type BillionContextConfig = {
	on?: boolean;
	/** Additional tool names whose exchanges never age out of protection (P1b). Invalid entries are dropped on read. */
	protectedTools?: string[];
	/** Tool names protected only for their newest exchanges (same aging window as compress, P1b). */
	protectedLatestTools?: string[];
	/** How many newest compress/latest-tool exchanges stay protected (default 3, P1b). */
	compressKeepRecent?: number;
	/** Opt-in: user turn-anchor messages stay verbatim and are carved out of folds (P1b). */
	turnAligned?: boolean;
	/** Opt-out (default on): graduated context enforcement (CONTEXT-ENFORCE). False keeps nudges only. */
	enforce?: boolean;
};

type BillionContextFile = Record<string, BillionContextConfig>;

function cleanToolNames(value: unknown): string[] | undefined {
	if (!Array.isArray(value)) return undefined;
	const out: string[] = [];
	for (const v of value) {
		if (typeof v !== "string") continue;
		const name = v.trim();
		if (name && name.length <= 100 && !out.includes(name)) out.push(name);
		if (out.length >= 100) break;
	}
	return out;
}

function cleanKeepRecent(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value) ? Math.min(1000, Math.max(0, Math.floor(value))) : undefined;
}

/** Normalized per-chat config: legacy `{ on }` rows read as defaults for every other field. */
export function normalizeBillionContextConfig(raw: unknown): BillionContextConfig {
	const r = (raw ?? {}) as BillionContextConfig;
	return {
		...(typeof r.on === "boolean" ? { on: r.on } : {}),
		...(cleanToolNames(r.protectedTools) ? { protectedTools: cleanToolNames(r.protectedTools) } : {}),
		...(cleanToolNames(r.protectedLatestTools) ? { protectedLatestTools: cleanToolNames(r.protectedLatestTools) } : {}),
		...(cleanKeepRecent(r.compressKeepRecent) !== undefined ? { compressKeepRecent: cleanKeepRecent(r.compressKeepRecent) } : {}),
		...(typeof r.turnAligned === "boolean" ? { turnAligned: r.turnAligned } : {}),
		...(typeof r.enforce === "boolean" ? { enforce: r.enforce } : {}),
	};
}

export class BillionContextSettings {
	constructor(
		private readonly dataDir: string,
		private backend?: ChatStateBackend,
	) {}

	private resolveBackend(): ChatStateBackend {
		this.backend ??= sharedChatStateBackend(this.dataDir);
		return this.backend;
	}

	private all(): BillionContextFile {
		return Object.fromEntries(this.resolveBackend().loadKind("billionContext")) as BillionContextFile;
	}
	configFor(conversationId: number): BillionContextConfig {
		return normalizeBillionContextConfig(this.all()[String(conversationId)]);
	}
	isOn(conversationId: number): boolean {
		return this.configFor(conversationId).on !== false;
	}
	update(conversationId: number, on: boolean): boolean {
		const next = { ...this.configFor(conversationId), on };
		this.resolveBackend().put("billionContext", String(conversationId), next);
		return on;
	}
	/** Merge a protection patch into the chat's config, preserving `on` and unrelated fields (P1b). */
	updateProtection(conversationId: number, patch: Omit<BillionContextConfig, "on">): BillionContextConfig {
		const next = normalizeBillionContextConfig({ ...this.configFor(conversationId), ...patch });
		this.resolveBackend().put("billionContext", String(conversationId), next);
		return next;
	}
}
