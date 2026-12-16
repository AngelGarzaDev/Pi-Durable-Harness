import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ChatStateBackend } from "./chat-state-db.js";
import { sharedChatStateBackend } from "./chat-state-shared.js";

// Chats the person deleted from the sidebar. Pi Durable 1.6.0 has no delete API, so a deleted chat is only hidden:
// its stored history stays in session.sqlite. A hard delete is a separate, later decision (see docs/agents/NOTES.md).

export function loadHiddenChatsLegacy(dataDir: string): Set<string> {
	try {
		const raw = JSON.parse(readFileSync(join(dataDir, "hidden-chats.json"), "utf8")) as unknown;
		if (Array.isArray(raw)) return new Set(raw.filter((id): id is string => typeof id === "string" && /^\d+$/.test(id)));
	} catch {
		// Nothing hidden yet.
	}
	return new Set();
}

export function loadHiddenChats(dataDir: string, backend?: ChatStateBackend): Set<string> {
	const b = backend ?? sharedChatStateBackend(dataDir);
	return new Set([...b.loadKind("hiddenChats")].filter(([key, value]) => /^\d+$/.test(key) && value === true).map(([key]) => key));
}

export function saveHiddenChats(dataDir: string, hidden: ReadonlySet<string>, backend?: ChatStateBackend): void {
	const b = backend ?? sharedChatStateBackend(dataDir);
	b.replaceKind("hiddenChats", new Map<string, unknown>([...hidden].map((id) => [String(id), true] as [string, unknown])));
}

// Picks the chat to show after one is deleted: the first visible chat other than the deleted one, or undefined.
// Visible chats are in the order the sidebar shows them.
export function nextVisibleChat(visibleIds: readonly string[], deletedId: string): string | undefined {
	return visibleIds.find((id) => id !== deletedId);
}
