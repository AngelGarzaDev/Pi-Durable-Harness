import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FOLDER_RE } from "../shared/confine.js";

// Each chat can work in its own folder directly under the workspace (/workspace/<name>). The folder is chosen when
// the chat is created; the folder itself can be renamed later (src/folder-rename.ts), which repoints the chat.
export const WORKSPACE_ROOT = "/workspace";
// The folder-name pattern is defined once in shared/confine.ts (app + runner); re-exported here
// under the name existing callers use.
export { FOLDER_RE };
export type ChatFolders = Record<string, string>;

const UNFILED_FOLDER_RE = /^chat-\d+$/;
const PRIVATE_FOLDER_RE = /^pdw-chat-\d+$/;

// The folder a chat with no chosen folder of its own lives in: every chat has an effective folder, and a
// numeric chat id's unfiled folder is `chat-<id>` (shown as "Unfiled"). A non-numeric id has no such
// deterministic name and keeps its own id as its folder name (the caller/start-up migration only assigns
// names that pass the folder rules).
export function defaultFolderFor(id: unknown): string {
	const s = String(id);
	return /^\d+$/.test(s) ? `chat-${s}` : s;
}

// True for an unfiled folder name (`chat-<id>`): the deterministic folder of a chat with no chosen folder.
export function isUnfiledFolderName(name: unknown): boolean {
	return typeof name === "string" && UNFILED_FOLDER_RE.test(name);
}

// True for a reserved folder name: unfiled folders (`chat-<digits>`) and the retired private folders of
// folderless chats (`pdw-chat-<digits>`). Neither can be chosen by the person as a folder name.
export function isReservedFolderName(name: unknown): boolean {
	return typeof name === "string" && (UNFILED_FOLDER_RE.test(name) || PRIVATE_FOLDER_RE.test(name));
}

// Returns the error message, or undefined when the name is a plain single folder name. No slashes, no "..".
// Names of the form chat-<id> and pdw-chat-<id> are reserved (unfiled/private chat folders), never
// user-chosen folders.
export function checkFolderName(name: unknown): string | undefined {
	if (typeof name !== "string") return "Folder must be text.";
	if (!FOLDER_RE.test(name) || name === "." || name.includes("..")) return "Folder must be 1–64 letters, digits, dots, dashes or underscores, starting with a letter or digit.";
	if (isReservedFolderName(name)) return "That folder name is reserved for private chat folders.";
	return undefined;
}

export function folderPath(name: string): string {
	return `${WORKSPACE_ROOT}/${name}`;
}

export function loadChatFolders(dataDir: string): ChatFolders {
	try {
		const raw = JSON.parse(readFileSync(join(dataDir, "chat-folders.json"), "utf8")) as unknown;
		if (raw && typeof raw === "object" && !Array.isArray(raw)) {
			// Drop "" keys/values (folderless chats no longer exist) and retired pdw-chat-<digits> values
			// (the deterministic chat-<id> default replaces them at runtime/migration). Keep chat-<digits>.
			return Object.fromEntries(
				Object.entries(raw).filter(
					(e): e is [string, string] => e[0] !== "" && typeof e[1] === "string" && e[1] !== "" && FOLDER_RE.test(e[1]) && !PRIVATE_FOLDER_RE.test(e[1]),
				),
			);
		}
	} catch {
		// Nothing saved yet.
	}
	return {};
}

export function saveChatFolders(dataDir: string, map: ChatFolders): void {
	mkdirSync(dataDir, { recursive: true });
	const path = join(dataDir, "chat-folders.json");
	// Strip entries for the retired "" folder and private pdw-chat-<digits> folders before writing.
	const clean = Object.fromEntries(
		Object.entries(map).filter(([id, folder]) => id !== "" && typeof folder === "string" && folder !== "" && !PRIVATE_FOLDER_RE.test(folder)),
	);
	writeFileSync(`${path}.tmp`, JSON.stringify(clean, null, 2));
	renameSync(`${path}.tmp`, path);
}
