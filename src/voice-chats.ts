import { existsSync, readFileSync } from "node:fs";
import { writeJsonAtomic } from "./json-file.js";

// One voice chat per folder, for the OpenAI-compatible API. Stored in
// DATA_DIR/voice-chats.json (folder -> conversation id).

// A corrupt voice-chats.json must not crash startup (BUG-14): start empty and log (the next save rewrites it).
export function loadVoiceChats(file: string): Record<string, string> {
	if (!existsSync(file)) return {};
	try {
		const raw = JSON.parse(readFileSync(file, "utf8")) as unknown;
		if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new Error("voice-chats.json must hold an object");
		const out: Record<string, string> = {};
		for (const [folder, id] of Object.entries(raw)) if (typeof id === "string") out[folder] = id;
		return out;
	} catch (error) {
		console.error("voice-chats.json is corrupt; starting with no voice chats:", error);
		return {};
	}
}

export function saveVoiceChats(file: string, voiceChats: Record<string, string>): void {
	writeJsonAtomic(file, voiceChats);
}
