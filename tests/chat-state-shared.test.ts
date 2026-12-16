// Arch B3a shared backend: one cached instance per resolved absolute dataDir, opened and
// migrated on first use, closed/evicted by closeSharedChatStateBackend, and never cached
// when opening (corrupt DB) fails.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ChatStateCorruptError, chatStateDbPath } from "../src/chats/chat-state-db.ts";
import { closeSharedChatStateBackend, sharedChatStateBackend } from "../src/chats/chat-state-shared.ts";

function tempDir(prefix = "chat-state-shared-"): string {
	return mkdtempSync(join(tmpdir(), prefix));
}

test("same dataDir returns the identical cached instance (resolved key)", () => {
	const dir = tempDir();
	try {
		const first = sharedChatStateBackend(dir);
		assert.equal(sharedChatStateBackend(dir), first, "second call returns the cached instance");
		assert.equal(sharedChatStateBackend(join(dir, ".")), first, "a path resolving to the same dir returns the cached instance");
	} finally {
		closeSharedChatStateBackend(dir);
	}
});

test("distinct dataDirs get distinct backends", () => {
	const dirA = tempDir("chat-state-shared-a-");
	const dirB = tempDir("chat-state-shared-b-");
	try {
		const a = sharedChatStateBackend(dirA);
		const b = sharedChatStateBackend(dirB);
		assert.notEqual(a, b, "different dirs must not share a backend");
		a.put("chatModels", "1", { provider: "anthropic", modelId: "only-in-a" });
		assert.equal(b.loadKind("chatModels").has("1"), false, "writes stay in their own dir's backend");
	} finally {
		closeSharedChatStateBackend(dirA);
		closeSharedChatStateBackend(dirB);
	}
});

test("migrate-on-first-open: seeded settings.json sections land in the backend", () => {
	const dir = tempDir();
	writeFileSync(
		join(dir, "settings.json"),
		JSON.stringify({
			chatModels: { "1": { provider: "openai", modelId: "gpt-4.1" } },
			thinking: { "2": { level: "high" } },
			keepGoing: { "3": { on: false, maxContinues: 3 } },
		}),
	);
	try {
		const backend = sharedChatStateBackend(dir);
		assert.deepEqual(backend.loadKind("chatModels"), new Map<string, unknown>([["1", { provider: "openai", modelId: "gpt-4.1" }]]));
		assert.deepEqual(backend.loadKind("thinking"), new Map<string, unknown>([["2", { level: "high" }]]));
		assert.deepEqual(backend.loadKind("keepGoing"), new Map<string, unknown>([["3", { on: false, maxContinues: 3 }]]));
		assert.equal(backend.getMeta("migrated:chatModels"), "1", "migration ran on first open");
	} finally {
		closeSharedChatStateBackend(dir);
	}
});

test("closeShared then reopen: a fresh instance, and written data persists", () => {
	const dir = tempDir();
	try {
		const first = sharedChatStateBackend(dir);
		first.put("chatModels", "1", { provider: "openai", modelId: "gpt-4.1" });
		closeSharedChatStateBackend(dir);
		assert.throws(() => first.loadKind("chatModels"), /closed/, "the closed instance is evicted, not handed back out");
		const second = sharedChatStateBackend(dir);
		assert.notEqual(second, first, "reopen creates a new instance");
		assert.deepEqual(second.loadKind("chatModels"), new Map<string, unknown>([["1", { provider: "openai", modelId: "gpt-4.1" }]]), "data written before close persists across reopen");
	} finally {
		closeSharedChatStateBackend(dir);
	}
	// Closing a dir with no cached backend is a no-op.
	assert.doesNotThrow(() => closeSharedChatStateBackend(tempDir("chat-state-shared-never-")));
});

test("corrupt DB file throws ChatStateCorruptError and is not cached", () => {
	const dir = tempDir();
	const dbPath = chatStateDbPath(dir);
	writeFileSync(dbPath, "this is not a sqlite database at all, padding padding padding");
	assert.throws(() => sharedChatStateBackend(dir), ChatStateCorruptError, "corrupt DB fails loud on first use");
	assert.throws(() => sharedChatStateBackend(dir), ChatStateCorruptError, "a failed open is not cached as a usable backend");
	try {
		// Remove the corrupt file: if the failure had been cached, this would still throw
		// or hand back a broken instance instead of opening cleanly.
		rmSync(dbPath);
		const backend = sharedChatStateBackend(dir);
		assert.deepEqual(backend.loadKind("chatModels"), new Map<string, unknown>(), "clean open after the corrupt file is gone");
	} finally {
		closeSharedChatStateBackend(dir);
	}
});
