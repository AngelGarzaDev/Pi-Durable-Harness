import { readSettingsFile, writeSettingsFile, isThinkingLevel, type ThinkingLevel } from "./settings.js";

// Per-chat thinking override, stored under the "thinking" key of settings.json (see settings.ts), like review.ts.
// No entry (or a null level) means: inherit the resolved default (workspace folder, then global Settings).
// The effective level is clamped to what the chat's model supports when it is applied (harness.ts).
export type ChatThinking = { level: ThinkingLevel | null };
type ThinkingFile = Record<string, ChatThinking>;

export class ThinkingSettings {
	constructor(private readonly dataDir: string) {}

	private all(): ThinkingFile {
		const raw = readSettingsFile(this.dataDir).thinking;
		return raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as ThinkingFile) : {};
	}

	// The chat's own override, or null when it inherits the default.
	get(conversationId: number): ThinkingLevel | null {
		const entry = this.all()[String(conversationId)];
		return entry && isThinkingLevel(entry.level) ? entry.level : null;
	}

	// level null (or "") clears the override, back to inheriting the default.
	update(conversationId: number, level: ThinkingLevel | null): ThinkingLevel | null {
		const data = readSettingsFile(this.dataDir);
		const map = this.all();
		if (level) map[String(conversationId)] = { level };
		else delete map[String(conversationId)];
		writeSettingsFile(this.dataDir, { ...data, thinking: map });
		return level;
	}
}
