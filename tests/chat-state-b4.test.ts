// Arch B4a acceptance: titles, chatInstructions and hiddenChats persist in the shared
// chat-state backend (migrated from their legacy JSON files on first use), and garbage
// written over those legacy files afterwards changes nothing — the public load/save APIs
// serve the sealed backend values.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadTitles, saveTitles } from "../src/chats.ts";
import { loadChatInstructions, saveChatInstructions } from "../src/chat-instructions.ts";
import { loadHiddenChats, saveHiddenChats } from "../src/hidden-chats.ts";
import { closeSharedChatStateBackend, sharedChatStateBackend } from "../src/chat-state-shared.ts";
import { loadChatActivity, pruneChatActivity, removeChatActivity, saveChatActivity, stampChatActivity } from "../src/chat-activity.ts";
import { loadSubagentParents, recordSubagentParent, removeSubagentParents, saveSubagentParents } from "../src/subagent-parents.ts";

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
