import { readFileSync } from "node:fs";
import { join } from "node:path";
import { writeJsonAtomic } from "../lib/json-file.js";
import { FOLDER_RE } from "../../shared/confine.js";

// Manual chat order within a folder (sidebar drag reorder, PLAN CHAT-REORDER). Stored as an ordered list of
// root chat ids per folder in DATA_DIR/chat-order.json, mirroring folder-pins.json: this is folder-keyed
// sidebar state, not per-chat state, so it lives beside folder-pins.json rather than as a chat-state kind
// (kinds are per-chat rows keyed by chat id; one folder row holding many ids would break the delete cascade
// and fork-copy that operate per chat). Only folder names that look like folder names are kept, ids are
// positive integers, deduped; a list that cleans to empty drops its folder key; a bad file loads as empty.
export type ChatOrder = Record<string, number[]>;

const NAME = FOLDER_RE;
// Defence-in-depth caps for the on-disk cleaner (a folder could in principle hold very many chats; the
// chat.order handler already bounds a saved list to the folder's real root chats).
export const MAX_CHAT_ORDER_FOLDERS = 10000;
export const MAX_CHAT_ORDER_PER_FOLDER = 10000;

export function cleanChatOrder(raw: unknown): ChatOrder {
	if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return {};
	const out: ChatOrder = {};
	for (const [folder, ids] of Object.entries(raw)) {
		if (!NAME.test(folder) || !Array.isArray(ids)) continue;
		const cleaned: number[] = [];
		const seen = new Set<number>();
		for (const id of ids) {
			if (typeof id === "number" && Number.isInteger(id) && id > 0 && !seen.has(id)) { seen.add(id); cleaned.push(id); }
			if (cleaned.length >= MAX_CHAT_ORDER_PER_FOLDER) break;
		}
		if (cleaned.length > 0) out[folder] = cleaned;
		if (Object.keys(out).length >= MAX_CHAT_ORDER_FOLDERS) break;
	}
	return out;
}

export function loadChatOrder(dataDir: string): ChatOrder {
	try {
		return cleanChatOrder(JSON.parse(readFileSync(join(dataDir, "chat-order.json"), "utf8")));
	} catch {
		return {};
	}
}

export function saveChatOrder(dataDir: string, order: ChatOrder): void {
	const path = join(dataDir, "chat-order.json");
	writeJsonAtomic(path, cleanChatOrder(order), { mkdir: true });
}
