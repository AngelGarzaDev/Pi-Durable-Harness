import { isProviderId, isRegisteredCustomProviderId, maxContextLimit, type ChatSettings, type ModelInfo } from "./settings.js";
import type { ChatStateBackend } from "./chat-state-db.js";
import { sharedChatStateBackend } from "./chat-state-shared.js";

// Per-chat model override, stored in the chat-state backend under the "chatModels" kind
// (migrated from the settings.json section by chat-state-migration.ts), like thinking.ts.
// No entry means: inherit the resolved default (workspace folder, then global Settings). The effective context
// limit is clamped to what the chat's model allows when the override is applied (withChatModel below).
export type ChatModel = { provider: string; modelId: string };
type ChatModelsFile = Record<string, ChatModel>;

export class ChatModelSettings {
	constructor(
		private readonly dataDir: string,
		private backend?: ChatStateBackend,
	) {}

	private resolveBackend(): ChatStateBackend {
		this.backend ??= sharedChatStateBackend(this.dataDir);
		return this.backend;
	}

	private all(): ChatModelsFile {
		return Object.fromEntries(this.resolveBackend().loadKind("chatModels")) as ChatModelsFile;
	}

	// The chat's own override, or undefined when it inherits the default. A stored entry is only trusted when its
	// provider is a known provider id and its modelId is a non-empty string; anything else inherits too.
	get(conversationId: number): ChatModel | undefined {
		const entry = this.all()[String(conversationId)] as Partial<ChatModel> | undefined;
		const provider = entry?.provider;
		const modelId = entry?.modelId;
		if (typeof provider !== "string" || !(isProviderId(provider) || isRegisteredCustomProviderId(provider)) || typeof modelId !== "string" || modelId === "") return undefined;
		return { provider, modelId };
	}

	// entry null clears the override, back to inheriting the default.
	update(conversationId: number, entry: ChatModel | null): void {
		if (entry) this.resolveBackend().put("chatModels", String(conversationId), entry);
		else this.resolveBackend().put("chatModels", String(conversationId), null);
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
