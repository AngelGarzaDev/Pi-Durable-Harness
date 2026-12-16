// Arch B4a acceptance: titles, chatInstructions and hiddenChats persist in the shared
// chat-state backend (migrated from their legacy JSON files on first use), and garbage
// written over those legacy files afterwards changes nothing — the public load/save APIs
// serve the sealed backend values.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadTitles, saveTitles } from "../src/chats/chats.ts";
import { loadChatInstructions, saveChatInstructions } from "../src/chats/chat-instructions.ts";
import { loadHiddenChats, saveHiddenChats } from "../src/chats/hidden-chats.ts";
import { closeSharedChatStateBackend, sharedChatStateBackend } from "../src/chats/chat-state-shared.ts";
import { loadChatActivity, pruneChatActivity, removeChatActivity, saveChatActivity, stampChatActivity } from "../src/chats/chat-activity.ts";
import { loadSubagentParents, recordSubagentParent, removeSubagentParents, saveSubagentParents } from "../src/chats/subagent-parents.ts";
import { loadChatFolders, saveChatFolders } from "../src/folders/chat-folder.ts";
import { loadVoiceChats, saveVoiceChats } from "../src/chats/voice-chats.ts";
import { migrateFolderlessChats } from "../src/folders/folder-migration.ts";

test("legacy titles/instructions/hidden chats migrate verbatim-cleaned, then backend saves survive garbage legacy overwrites", () => {
	const dir = mkdtempSync(join(tmpdir(), "chat-state-b4-"));
	writeFileSync(join(dir, "chats.json"), JSON.stringify({ "1": "hello", "2": 42 }));
	writeFileSync(join(dir, "chat-instructions.json"), JSON.stringify({ "1": "do x", "2": 42 }));
	writeFileSync(join(dir, "hidden-chats.json"), JSON.stringify(["3", "1", "x"]));
	try {
		const backend = sharedChatStateBackend(dir);
		// Titles migrate verbatim (the non-string value is kept); instructions drop the
		// non-string entry on load; hidden keeps only the numeric ids.
		assert.deepEqual(loadTitles(dir, backend), { "1": "hello", "2": 42 }, "titles verbatim after migration");
		assert.deepEqual(loadChatInstructions(dir, backend), { "1": "do x" }, "instructions string-values-only after migration");
		assert.deepEqual(new Set(loadHiddenChats(dir, backend)), new Set(["1", "3"]), "hidden numeric ids after migration");
		assert.deepEqual(backend.loadKind("hiddenChats"), new Map<string, unknown>([["1", true], ["3", true]]), "hiddenChats rows after migration");

		saveTitles(dir, { "1": "hello v2", "3": "third" }, backend);
		saveChatInstructions(dir, { "1": "do y", "4": "new" }, backend);
		saveHiddenChats(dir, new Set(["1", "3", "7"]), backend);

		// Overwrite all three legacy files with garbage bytes: the sealed backend must not notice.
		for (const file of ["chats.json", "chat-instructions.json", "hidden-chats.json"]) {
			writeFileSync(join(dir, file), Buffer.from([0xde, 0xad, 0xbe, 0xef, 0x00, 0xff]));
		}
		assert.deepEqual(loadTitles(dir, backend), { "1": "hello v2", "3": "third" }, "titles unchanged after garbage chats.json");
		assert.deepEqual(loadChatInstructions(dir, backend), { "1": "do y", "4": "new" }, "instructions unchanged after garbage chat-instructions.json");
		assert.deepEqual(new Set(loadHiddenChats(dir, backend)), new Set(["1", "3", "7"]), "hidden unchanged after garbage hidden-chats.json");
		assert.deepEqual(backend.loadKind("hiddenChats"), new Map<string, unknown>([["1", true], ["3", true], ["7", true]]), "hiddenChats rows after saved changes");
	} finally {
		closeSharedChatStateBackend(dir);
	}
});

test("B4b activity: legacy chat-activity.json migrates finite-only, save cleans NaN/garbage, stamp/remove/prune round-trip", () => {
	const dir = mkdtempSync(join(tmpdir(), "chat-state-b4b-activity-"));
	// Raw JSON text: 1e999 parses to Infinity in JS, so the finite-only cleaner must drop it,
	// along with the string and null entries; only the finite numbers migrate.
	writeFileSync(join(dir, "chat-activity.json"), '{"1":111,"2":"later","3":null,"4":1e999,"5":222.5}');
	try {
		const backend = sharedChatStateBackend(dir);
		assert.deepEqual(loadChatActivity(dir, backend), { "1": 111, "5": 222.5 }, "migrated activity is finite-only");
		assert.deepEqual(backend.loadKind("chatActivity"), new Map<string, unknown>([["1", 111], ["5", 222.5]]), "chatActivity rows after migration");
		// Save cleans exactly like load: NaN, Infinity and string garbage never reach the backend.
		saveChatActivity(dir, { "1": 111, "6": Number.NaN, "7": Number.POSITIVE_INFINITY, "8": "garbage" as unknown as number }, backend);
		assert.deepEqual(backend.loadKind("chatActivity"), new Map<string, unknown>([["1", 111]]), "saveChatActivity cleans NaN/Infinity/garbage before replaceKind");
		assert.deepEqual(loadChatActivity(dir, backend), { "1": 111 });
		const map = loadChatActivity(dir, backend);
		stampChatActivity(map, "9", 999);
		stampChatActivity(map, 10, 1000);
		assert.equal(removeChatActivity(map, ["1"]), true);
		assert.equal(pruneChatActivity(map, new Set(["9"])), true, "prune drops 10, which is not in the known set");
		saveChatActivity(dir, map, backend);
		assert.deepEqual(loadChatActivity(dir, backend), { "9": 999 }, "stamp/remove/prune survive a save+load round-trip");
		assert.deepEqual(backend.loadKind("chatActivity"), new Map<string, unknown>([["9", 999]]));
	} finally {
		closeSharedChatStateBackend(dir);
	}
});

test("B4b parents: legacy subagent-parents.json migrates cleaned, record round-trips, remove is key-only", () => {
	const dir = mkdtempSync(join(tmpdir(), "chat-state-b4b-parents-"));
	writeFileSync(
		join(dir, "subagent-parents.json"),
		JSON.stringify({
			"5": { role: "reviewer", parentId: "1", extra: "dropped" },
			x: { role: "oracle", parentId: "1" },
			"6": { role: "", parentId: "1" },
			"7": { role: "oracle", parentId: "nope" },
			"8": { role: "oracle" },
		}),
	);
	try {
		const backend = sharedChatStateBackend(dir);
		assert.deepEqual(loadSubagentParents(dir, backend), { "5": { role: "reviewer", parentId: "1" } }, "migrated parents keep only the cleaned good row, extras dropped");
		const parents = loadSubagentParents(dir, backend);
		recordSubagentParent(parents, "7", "5", "researcher");
		saveSubagentParents(dir, parents, backend);
		assert.deepEqual(loadSubagentParents(dir, backend), {
			"5": { role: "reviewer", parentId: "1" },
			"7": { role: "researcher", parentId: "5" },
		}, "recordSubagentParent survives a save+load round-trip");
		// Key-only pin: removing parent 5 deletes its own row, never child 7's row pointing at it.
		assert.equal(removeSubagentParents(parents, ["5"]), true);
		saveSubagentParents(dir, parents, backend);
		assert.deepEqual(loadSubagentParents(dir, backend), { "7": { role: "researcher", parentId: "5" } }, "removeSubagentParents(parent) leaves the child row intact after save/load");
	} finally {
		closeSharedChatStateBackend(dir);
	}
});

test("B4c folders: legacy migrates load-cleaned, save filter (no FOLDER_RE) asymmetry survives on loadKind but public load drops it", () => {
	const dir = mkdtempSync(join(tmpdir(), "chat-state-b4c-folders-"));
	// Valid entries plus every load-cleaner rejection: "" value, pdw-chat-* value, FOLDER_RE-invalid
	// ("../etc"), non-string value (7), and the "" key.
	writeFileSync(
		join(dir, "chat-folders.json"),
		JSON.stringify({ "1": "notes", "2": "chat-2", "3": "", "4": "pdw-chat-4", "5": "../etc", "6": 7, "7": "pdw-chat-7", "": "notes" }),
	);
	try {
		const backend = sharedChatStateBackend(dir);
		assert.deepEqual(loadChatFolders(dir, backend), { "1": "notes", "2": "chat-2" }, "migrated folders keep only load-cleaned valid entries");
		assert.deepEqual(backend.loadKind("chatFolders"), new Map<string, unknown>([["1", "notes"], ["2", "chat-2"]]), "chatFolders rows after migration");
		// B4c flip: the save cleaner has NO FOLDER_RE check (exact former predicate), so "../etc"
		// is stored, while ""/pdw entries are still stripped on save. Public load then drops
		// the FOLDER_RE-invalid row again — the asymmetry is preserved end to end.
		saveChatFolders(dir, { "8": "../etc", "9": "notes", "10": "pdw-chat-10", "11": "", "": "notes" }, backend);
		assert.deepEqual(backend.loadKind("chatFolders"), new Map<string, unknown>([["8", "../etc"], ["9", "notes"]]), "saveChatFolders stores the FOLDER_RE-invalid entry (save-filter asymmetry)");
		assert.deepEqual(loadChatFolders(dir, backend), { "9": "notes" }, "public load drops the FOLDER_RE-invalid row");
	} finally {
		closeSharedChatStateBackend(dir);
	}
});

test("B4c voice: legacy migrates string-values-only, save/load round-trips through voiceChats kind", () => {
	const dir = mkdtempSync(join(tmpdir(), "chat-state-b4c-voice-"));
	writeFileSync(join(dir, "voice-chats.json"), JSON.stringify({ folderA: "5", folderB: 42 }));
	try {
		const backend = sharedChatStateBackend(dir);
		assert.deepEqual(loadVoiceChats(dir, backend), { folderA: "5" }, "migrated voice chats keep only string values");
		assert.deepEqual(backend.loadKind("voiceChats"), new Map<string, unknown>([["folderA", "5"]]), "voiceChats rows after migration");
		saveVoiceChats(dir, { folderA: "5", folderC: "9" }, backend);
		assert.deepEqual(loadVoiceChats(dir, backend), { folderA: "5", folderC: "9" }, "saveVoiceChats round-trips");
		assert.deepEqual(backend.loadKind("voiceChats"), new Map<string, unknown>([["folderA", "5"], ["folderC", "9"]]), "voiceChats rows after save");
	} finally {
		closeSharedChatStateBackend(dir);
	}
});

test("B4c sole-source folderless: raw pdw-chat-7 recovers after cleaned seed seals empty, second run assigns nothing", () => {
	const root = mkdtempSync(join(tmpdir(), "chat-state-b4c-sole-"));
	const dataDir = join(root, "data");
	const workspaceRoot = join(root, "workspace");
	mkdirSync(dataDir, { recursive: true });
	mkdirSync(join(workspaceRoot, "pdw-chat-7"), { recursive: true });
	writeFileSync(join(workspaceRoot, "pdw-chat-7", "hello.txt"), "hello\n");
	const legacyText = JSON.stringify({ "7": "pdw-chat-7" }, null, 2) + "\n";
	writeFileSync(join(dataDir, "chat-folders.json"), legacyText);
	try {
		const backend = sharedChatStateBackend(dataDir);
		// The cleaned seed drops pdw-chat-7, so the DB starts empty for this chat: only the RAW
		// legacy read in folder-migration can still recover it.
		assert.deepEqual(backend.loadKind("chatFolders"), new Map(), "cleaned migration seals chatFolders empty for the sole-source pdw chat");
		const result = migrateFolderlessChats({ workspaceRoot, dataDir, backend });
		assert.deepEqual(result.assigned, ["7"], "raw candidate recovery assigns chat-7");
		assert.deepEqual(result.moved, ["7"]);
		assert.deepEqual(backend.loadKind("chatFolders"), new Map<string, unknown>([["7", "chat-7"]]), "finalMap persisted via backend");
		assert.deepEqual(loadChatFolders(dataDir, backend), { "7": "chat-7" });
		// B4c flip: folder-migration no longer writes the legacy chat-folders.json.
		assert.equal(readFileSync(join(dataDir, "chat-folders.json"), "utf8"), legacyText, "legacy chat-folders.json unchanged by folder-migration");
		assert.equal(readFileSync(join(workspaceRoot, "chat-7", "hello.txt"), "utf8"), "hello\n");
		const second = migrateFolderlessChats({ workspaceRoot, dataDir, backend });
		assert.deepEqual(second.assigned, [], "second run: DB chat-7 wins over raw pdw-chat-7, so nothing is assigned again");
		assert.deepEqual(second.moved, []);
		assert.deepEqual(backend.loadKind("chatFolders"), new Map<string, unknown>([["7", "chat-7"]]));
	} finally {
		closeSharedChatStateBackend(dataDir);
	}
});
