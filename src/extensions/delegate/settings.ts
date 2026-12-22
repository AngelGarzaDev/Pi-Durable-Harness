// Per-chat switch for billion-context delegates (D3). ON by default (owner decision 2026-12-11,
// reversing the original off-by-default opt-in): a chat with no entry gets delegates, and only an
// explicit { on: false } turns it off for that chat. Stored in the chat-state backend under "delegates",
// keyed by conversation id, clone of BillionContextSettings.
import { maxSubagentsOf, readSettingsFile } from "../../chats/settings.js";
import type { ChatStateBackend } from "../../chats/chat-state-db.js";
import { sharedChatStateBackend } from "../../chats/chat-state-shared.js";

type DelegatesFile = Record<string, { on?: boolean }>;

/** Per-child budget record (DELEGATE-BUDGET): written at delegate spawn, reset per continuation chunk. */
export interface DelegateBudgetRecord {
	/** The parent chat that spawned this child: delegate_continue refuses records owned by another chat. */
	parentId: string;
	agent: string;
	startedAt: number;
	deadline: number;
	maxTurns: number;
	continuations: number;
}

function asBudgetRecord(value: unknown): DelegateBudgetRecord | undefined {
	if (!value || typeof value !== "object") return undefined;
	const r = value as Partial<DelegateBudgetRecord>;
	const { parentId, agent, startedAt, deadline, maxTurns, continuations } = r;
	if (typeof parentId !== "string" || typeof agent !== "string" || typeof startedAt !== "number" || typeof deadline !== "number" || typeof maxTurns !== "number" || typeof continuations !== "number") return undefined;
	if (!Number.isFinite(startedAt) || !Number.isFinite(deadline) || !Number.isFinite(maxTurns) || !Number.isFinite(continuations)) return undefined;
	return { parentId, agent, startedAt, deadline, maxTurns, continuations };
}

export class DelegateSettings {
	constructor(
		private readonly dataDir: string,
		private backend?: ChatStateBackend,
	) {}

	private resolveBackend(): ChatStateBackend {
		this.backend ??= sharedChatStateBackend(this.dataDir);
		return this.backend;
	}

	private all(): DelegatesFile {
		return Object.fromEntries(this.resolveBackend().loadKind("delegates")) as DelegatesFile;
	}
	isOn(conversationId: number): boolean {
		return this.all()[String(conversationId)]?.on !== false;
	}
	/**
	 * The global subagent cap (Settings > General > "Max subagents"), re-read per spawn so a change
	 * applies at once without reinstalling anything. Absent/invalid saved values use the default.
	 */
	maxRunning(): number {
		return maxSubagentsOf(readSettingsFile(this.dataDir) as { maxSubagents?: unknown });
	}
	update(conversationId: number, on: boolean): boolean {
		this.resolveBackend().put("delegates", String(conversationId), { on });
		return on;
	}
	/** The budget record for a delegate child chat, or undefined when the child has none (never spawned via delegate, or a corrupt row). */
	budgetFor(childId: string): DelegateBudgetRecord | undefined {
		return asBudgetRecord(this.resolveBackend().loadKind("delegateBudgets").get(String(childId)));
	}
	/** Record (or replace) a child's budget at spawn and at each continuation chunk. */
	recordBudget(childId: string, record: DelegateBudgetRecord): void {
		this.resolveBackend().put("delegateBudgets", String(childId), { ...record });
	}
}
