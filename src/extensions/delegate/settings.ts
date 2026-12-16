// Per-chat switch for billion-context delegates (D3). ON by default (owner decision 2026-12-11,
// reversing the original off-by-default opt-in): a chat with no entry gets delegates, and only an
// explicit { on: false } turns it off for that chat. Stored in the chat-state backend under "delegates",
// keyed by conversation id, clone of BillionContextSettings.
import { maxSubagentsOf, readSettingsFile } from "../../chats/settings.js";
import type { ChatStateBackend } from "../../chats/chat-state-db.js";
import { sharedChatStateBackend } from "../../chats/chat-state-shared.js";

type DelegatesFile = Record<string, { on?: boolean }>;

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
}
