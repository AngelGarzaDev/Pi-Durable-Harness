import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ChatStateBackend } from "./chat-state-db.js";
import { sharedChatStateBackend } from "./chat-state-shared.js";

// Last-activity timestamps for the sidebar (Card 4D). Stored as Record<chatId, epochMs>, migrated
// to the chat-state backend kind "chatActivity" (Arch B4b); the legacy DATA_DIR/chat-activity.json
// is read only by loadChatActivityLegacy (migration). A missing or corrupt source loads as empty.
// Pure/clock-injectable so tests can pass now.

export type ChatActivity = Record<string, number>;

function cleanActivity(raw: unknown): ChatActivity {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
	const out: ChatActivity = {};
	for (const [key, value] of Object.entries(raw)) {
		if (typeof value === "number" && Number.isFinite(value)) out[String(key)] = value;
	}
	return out;
}

export function loadChatActivityLegacy(dataDir: string): ChatActivity {
	try {
		return cleanActivity(JSON.parse(readFileSync(join(dataDir, "chat-activity.json"), "utf8")));
	} catch {
		return {};
	}
}

export function loadChatActivity(dataDir: string, backend?: ChatStateBackend): ChatActivity {
	const b = backend ?? sharedChatStateBackend(dataDir);
	return cleanActivity(Object.fromEntries(b.loadKind("chatActivity")));
}

export function saveChatActivity(dataDir: string, map: ChatActivity, backend?: ChatStateBackend): void {
	const b = backend ?? sharedChatStateBackend(dataDir);
	b.replaceKind("chatActivity", new Map(Object.entries(cleanActivity(map))));
}

export function stampChatActivity(map: ChatActivity, id: string | number, now: number = Date.now()): ChatActivity {
	map[String(id)] = now;
	return map;
}

// Bug H: drop the given chats' activity entries in place (chat delete + folder delete). Returns
// whether anything changed, so the caller saves only when the map actually shrank.
export function removeChatActivity(map: ChatActivity, ids: Iterable<string | number>): boolean {
	let changed = false;
	for (const id of ids) {
		const key = String(id);
		if (key in map) {
			delete map[key];
			changed = true;
		}
	}
	return changed;
}

// Bug H: drop entries for chats that are no longer known at all (one startup pass over every id
// in allConversations(), hidden and task-owned chats included). Returns whether anything changed.
export function pruneChatActivity(map: ChatActivity, known: Iterable<string | number>): boolean {
	const keep = new Set([...known].map(String));
	let changed = false;
	for (const key of Object.keys(map)) {
		if (!keep.has(key)) {
			delete map[key];
			changed = true;
		}
	}
	return changed;
}
