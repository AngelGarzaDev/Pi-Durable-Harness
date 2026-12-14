import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// Last-activity timestamps for the sidebar (Card 4D). Stored as Record<chatId, epochMs> in
// DATA_DIR/chat-activity.json, cloned from the folder-pins.ts storage shape: a missing or corrupt
// file loads as empty, and saves are atomic (tmp + rename). Pure/clock-injectable so tests can pass now.

export type ChatActivity = Record<string, number>;

function cleanActivity(raw: unknown): ChatActivity {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
	const out: ChatActivity = {};
	for (const [key, value] of Object.entries(raw)) {
		if (typeof value === "number" && Number.isFinite(value)) out[String(key)] = value;
	}
	return out;
}

export function loadChatActivity(dataDir: string): ChatActivity {
	try {
		return cleanActivity(JSON.parse(readFileSync(join(dataDir, "chat-activity.json"), "utf8")));
	} catch {
		return {};
	}
}

export function saveChatActivity(dataDir: string, map: ChatActivity): void {
	mkdirSync(dataDir, { recursive: true });
	const path = join(dataDir, "chat-activity.json");
	writeFileSync(`${path}.tmp`, JSON.stringify(cleanActivity(map), null, 2));
	renameSync(`${path}.tmp`, path);
}

export function stampChatActivity(map: ChatActivity, id: string | number, now: number = Date.now()): ChatActivity {
	map[String(id)] = now;
	return map;
}
