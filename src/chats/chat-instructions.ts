import { readFileSync } from "node:fs";
import { join } from "node:path";
import { INSTRUCTIONS } from "../agent/prompt.js";
import type { ChatStateBackend } from "./chat-state-db.js";
import { sharedChatStateBackend } from "./chat-state-shared.js";

// Extra instructions per chat, keyed by conversation id. They are added after the base prompt,
// so the workspace rules in INSTRUCTIONS always stay in force. Pi Durable stores the result per conversation.
export const MAX_CHAT_INSTRUCTIONS = 8000;
export type ChatInstructions = Record<string, string>;

export function loadChatInstructionsLegacy(dataDir: string): ChatInstructions {
	try {
		const raw = JSON.parse(readFileSync(join(dataDir, "chat-instructions.json"), "utf8")) as unknown;
		if (raw && typeof raw === "object" && !Array.isArray(raw)) {
			return Object.fromEntries(Object.entries(raw).filter((e): e is [string, string] => typeof e[1] === "string"));
		}
	} catch {
		// Nothing saved yet.
	}
	return {};
}

export function loadChatInstructions(dataDir: string, backend?: ChatStateBackend): ChatInstructions {
	const b = backend ?? sharedChatStateBackend(dataDir);
	return Object.fromEntries([...b.loadKind("chatInstructions")].filter((e): e is [string, string] => typeof e[1] === "string"));
}

export function saveChatInstructions(dataDir: string, map: ChatInstructions, backend?: ChatStateBackend): void {
	const b = backend ?? sharedChatStateBackend(dataDir);
	b.replaceKind("chatInstructions", new Map(Object.entries(map)));
}

// The text sent to the model: the base prompt, then this chat's extra instructions if there are any.
// The workspace location (see workspaceLocationText) is a system rule, so it sits after the base prompt, not in the
// person's block. The person's own text, if any, follows.
export function composeInstructions(extra: string | undefined, location?: string): string {
	const base = location ? `${INSTRUCTIONS}\n\n${location}` : INSTRUCTIONS;
	const text = (extra ?? "").trim();
	if (!text) return base;
	return `${base}\n\nInstructions from the person for this chat. Follow them unless they conflict with the rules above:\n${text}`;
}

// Returns an error message, or undefined when the text is acceptable.
export function checkChatInstructions(text: unknown): string | undefined {
	if (typeof text !== "string") return "Instructions must be text.";
	if (text.length > MAX_CHAT_INSTRUCTIONS) return `Instructions are longer than ${MAX_CHAT_INSTRUCTIONS} characters.`;
	return undefined;
}
