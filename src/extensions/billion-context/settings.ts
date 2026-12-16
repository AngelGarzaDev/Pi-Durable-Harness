// Per-chat switch for the billion-context port (folding). On by default for every chat (user decision, 2026-12-05);
// a chat turns it off with { on: false }. Stored in the chat-state backend under "billionContext", keyed by conversation id.
import type { ChatStateBackend } from "../../chats/chat-state-db.js";
import { sharedChatStateBackend } from "../../chats/chat-state-shared.js";

type BillionContextFile = Record<string, { on?: boolean }>;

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
	isOn(conversationId: number): boolean {
		return this.all()[String(conversationId)]?.on !== false;
	}
	update(conversationId: number, on: boolean): boolean {
		this.resolveBackend().put("billionContext", String(conversationId), { on });
		return on;
	}
}
