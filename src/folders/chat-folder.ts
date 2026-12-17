import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ChatStateBackend } from "../chats/chat-state-db.js";
import { sharedChatStateBackend } from "../chats/chat-state-shared.js";
import { FOLDER_RE } from "../../shared/confine.js";

// Each chat can work in its own folder directly under the workspace (/workspace/<name>). The folder is chosen when
// the chat is created; the folder itself can be renamed later (src/folders/rename-plan.ts), which repoints the chat.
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

// Load cleaner (exact former load predicate): drop "" keys/values and retired
// pdw-chat-<digits> values, require a string FOLDER_RE value. Keep chat-<digits>.
function cleanChatFoldersOnLoad(raw: unknown): ChatFolders {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
	return Object.fromEntries(
		Object.entries(raw).filter(
			(e): e is [string, string] => e[0] !== "" && typeof e[1] === "string" && e[1] !== "" && FOLDER_RE.test(e[1]) && !PRIVATE_FOLDER_RE.test(e[1]),
		),
	);
}

// Save cleaner (exact former save predicate, deliberately WITHOUT FOLDER_RE):
// strip entries for the retired "" folder and private pdw-chat-<digits> folders.
function cleanChatFoldersOnSave(map: ChatFolders): ChatFolders {
	return Object.fromEntries(
		Object.entries(map).filter(([id, folder]) => id !== "" && typeof folder === "string" && folder !== "" && !PRIVATE_FOLDER_RE.test(folder)),
	);
}

export function loadChatFoldersLegacy(dataDir: string): ChatFolders {
	try {
		const raw = JSON.parse(readFileSync(join(dataDir, "chat-folders.json"), "utf8")) as unknown;
		return cleanChatFoldersOnLoad(raw);
	} catch {
		// Nothing saved yet.
	}
	return {};
}

export function loadChatFolders(dataDir: string, backend?: ChatStateBackend): ChatFolders {
	const b = backend ?? sharedChatStateBackend(dataDir);
	return cleanChatFoldersOnLoad(Object.fromEntries(b.loadKind("chatFolders")));
}

export function saveChatFolders(dataDir: string, map: ChatFolders, backend?: ChatStateBackend): void {
	const b = backend ?? sharedChatStateBackend(dataDir);
	b.replaceKind("chatFolders", new Map(Object.entries(cleanChatFoldersOnSave(map))));
}
