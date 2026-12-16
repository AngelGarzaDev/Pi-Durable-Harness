import { isThinkingLevel, type ThinkingLevel } from "./settings.js";
import type { ChatStateBackend } from "./chat-state-db.js";
import { sharedChatStateBackend } from "./chat-state-shared.js";

// Per-chat thinking override, stored in the chat-state backend under the "thinking" kind
// (migrated from the settings.json section by chat-state-migration.ts), like review.ts.
// No entry (or a null level) means: inherit the resolved default (workspace folder, then global Settings).
// The effective level is clamped to what the chat's model supports when it is applied (harness.ts).
export type ChatThinking = { level: ThinkingLevel | null };
type ThinkingFile = Record<string, ChatThinking>;

export class ThinkingSettings {
	constructor(
		private readonly dataDir: string,
		private backend?: ChatStateBackend,
	) {}

	private resolveBackend(): ChatStateBackend {
		this.backend ??= sharedChatStateBackend(this.dataDir);
		return this.backend;
	}

	private all(): ThinkingFile {
		return Object.fromEntries(this.resolveBackend().loadKind("thinking")) as ThinkingFile;
	}

	// The chat's own override, or null when it inherits the default.
	get(conversationId: number): ThinkingLevel | null {
		const entry = this.all()[String(conversationId)];
		return entry && isThinkingLevel(entry.level) ? entry.level : null;
	}

	// level null (or "") clears the override, back to inheriting the default.
	update(conversationId: number, level: ThinkingLevel | null): ThinkingLevel | null {
		if (level) this.resolveBackend().put("thinking", String(conversationId), { level });
		else this.resolveBackend().put("thinking", String(conversationId), null);
		return level;
	}
}
