import { existsSync, readFileSync } from "node:fs";
import type { ChatStateBackend } from "./chat-state-db.js";
import { sharedChatStateBackend } from "./chat-state-shared.js";

// One voice chat per folder, for the OpenAI-compatible API. Stored in the chat-state
// backend kind "voiceChats" (folder -> conversation id); the legacy
// DATA_DIR/voice-chats.json is read only by loadVoiceChatsLegacy (migration).

function cleanVoiceChats(raw: unknown): Record<string, string> {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
	const out: Record<string, string> = {};
	for (const [folder, id] of Object.entries(raw)) if (typeof id === "string") out[folder] = id;
	return out;
}

// A corrupt voice-chats.json must not crash startup (BUG-14): start empty and log (the next save rewrites it).
export function loadVoiceChatsLegacy(file: string): Record<string, string> {
	if (!existsSync(file)) return {};
	try {
		const raw = JSON.parse(readFileSync(file, "utf8")) as unknown;
		if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new Error("voice-chats.json must hold an object");
		return cleanVoiceChats(raw);
	} catch (error) {
		console.error("voice-chats.json is corrupt; starting with no voice chats:", error);
		return {};
	}
}

export function loadVoiceChats(dataDir: string, backend?: ChatStateBackend): Record<string, string> {
	const b = backend ?? sharedChatStateBackend(dataDir);
	return cleanVoiceChats(Object.fromEntries(b.loadKind("voiceChats")));
}

export function saveVoiceChats(dataDir: string, voiceChats: Record<string, string>, backend?: ChatStateBackend): void {
	const b = backend ?? sharedChatStateBackend(dataDir);
	b.replaceKind("voiceChats", new Map(Object.entries(voiceChats)));
}
