import { isProviderId, maxContextLimit, readSettingsFile, writeSettingsFile, type ChatSettings, type ModelInfo } from "./settings.js";

// Per-chat model override, stored under the "chatModels" key of settings.json (see settings.ts), like thinking.ts.
// No entry means: inherit the resolved default (workspace folder, then global Settings). The effective context
// limit is clamped to what the chat's model allows when the override is applied (withChatModel below).
export type ChatModel = { provider: string; modelId: string };
type ChatModelsFile = Record<string, ChatModel>;

export class ChatModelSettings {
	constructor(private readonly dataDir: string) {}

	private all(): ChatModelsFile {
		const raw = readSettingsFile(this.dataDir).chatModels;
		return raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as ChatModelsFile) : {};
	}

	// The chat's own override, or undefined when it inherits the default. A stored entry is only trusted when its
	// provider is a known provider id and its modelId is a non-empty string; anything else inherits too.
	get(conversationId: number): ChatModel | undefined {
		const entry = this.all()[String(conversationId)] as Partial<ChatModel> | undefined;
		const provider = entry?.provider;
		const modelId = entry?.modelId;
		if (!isProviderId(provider) || typeof modelId !== "string" || modelId === "") return undefined;
		return { provider, modelId };
	}

	// entry null clears the override, back to inheriting the default.
	update(conversationId: number, entry: ChatModel | null): void {
		const data = readSettingsFile(this.dataDir);
		const map = this.all();
		if (entry) map[String(conversationId)] = entry;
		else delete map[String(conversationId)];
		writeSettingsFile(this.dataDir, { ...data, chatModels: map });
	}
}

// The settings a chat really runs with: `s` with the chat's own model overlaid. No entry (or a model the lookup
// no longer knows) leaves `s` unchanged. The context limit only ever shrinks under the overlay, so a chat model
// with a smaller window keeps room for the answer (maxContextLimit, as checkSettings enforces for saved settings).
export function withChatModel<S extends ChatSettings>(
	s: S,
	entry: ChatModel | undefined,
	lookup: (modelId: string, provider?: string) => ModelInfo | undefined,
): S {
	if (!entry) return s;
	const info = lookup(entry.modelId, entry.provider);
	if (!info) return s;
	return { ...s, provider: entry.provider, modelId: entry.modelId, contextLimit: Math.min(s.contextLimit, maxContextLimit(info)) };
}
