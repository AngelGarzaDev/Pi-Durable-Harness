// Per-chat instructions: composition with the base prompt, validation, and storage on disk.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkChatInstructions, composeInstructions, loadChatInstructions, MAX_CHAT_INSTRUCTIONS, saveChatInstructions } from "../src/chats/chat-instructions.js";
import { INSTRUCTIONS } from "../src/agent/prompt.js";
import { closeSharedChatStateBackend, sharedChatStateBackend } from "../src/chats/chat-state-shared.ts";

test("no extra text sends exactly the base prompt", () => {
	assert.equal(composeInstructions(undefined), INSTRUCTIONS);
	assert.equal(composeInstructions(""), INSTRUCTIONS);
	assert.equal(composeInstructions("   \n "), INSTRUCTIONS);
});

test("extra text is appended after the base rules, trimmed", () => {
	const text = composeInstructions("  Answer in French.  ");
	assert.ok(text.startsWith(INSTRUCTIONS), "base prompt stays first");
	assert.ok(text.endsWith("Answer in French."), "extra text comes last, trimmed");
	assert.ok(text.includes("Follow them unless they conflict with the rules above"));
});

test("checkChatInstructions refuses non-text and text over the limit", () => {
	assert.equal(checkChatInstructions("ok"), undefined);
	assert.equal(checkChatInstructions(""), undefined, "empty clears the instructions");
	assert.match(checkChatInstructions(42) ?? "", /must be text/);
	assert.match(checkChatInstructions("x".repeat(MAX_CHAT_INSTRUCTIONS + 1)) ?? "", /longer than 8000/);
});

test("save and load round-trip through the chat-state backend", () => {
	// B4a flip: instructions persist as SQLite backend rows now, not in chat-instructions.json, so a garbage
	// legacy overwrite after saving changes nothing (the corrupt-seed case below keeps the empty-load pin).
	const dir = mkdtempSync(join(tmpdir(), "pdw-instr-"));
	try {
		const backend = sharedChatStateBackend(dir);
		assert.deepEqual(loadChatInstructions(dir, backend), {});
		saveChatInstructions(dir, { "3": "Be brief.", "5": "Use metric units." }, backend);
		assert.deepEqual(loadChatInstructions(dir, backend), { "3": "Be brief.", "5": "Use metric units." });
		writeFileSync(join(dir, "chat-instructions.json"), "{not json");
		assert.deepEqual(loadChatInstructions(dir, backend), { "3": "Be brief.", "5": "Use metric units." }, "garbage legacy file after backend save is ignored");
	} finally {
		closeSharedChatStateBackend(dir);
	}
});

test("a corrupt legacy file seeded before first load migrates as empty", () => {
	// B4a flip: the corrupt shape moved to its own fresh dir seeded before first load (the backend seals
	// the kind at first load/migration, so reusing the saved dir above could no longer read it as empty).
	const dir = mkdtempSync(join(tmpdir(), "pdw-instr-"));
	writeFileSync(join(dir, "chat-instructions.json"), "{not json");
	try {
		assert.deepEqual(loadChatInstructions(dir), {});
	} finally {
		closeSharedChatStateBackend(dir);
	}
});

test("load drops entries that are not strings", () => {
	// Seeded before first load, so migrate-on-first-use keeps this case valid unchanged; only the shared-backend cleanup is added.
	const dir = mkdtempSync(join(tmpdir(), "pdw-instr-"));
	writeFileSync(join(dir, "chat-instructions.json"), JSON.stringify({ "1": "ok", "2": 7, "3": null }));
	try {
		assert.deepEqual(loadChatInstructions(dir), { "1": "ok" });
	} finally {
		closeSharedChatStateBackend(dir);
	}
});
