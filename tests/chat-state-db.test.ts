// Arch B1 ChatStateBackend (SQLite) tests: round-trip/reopen, put-null, replaceKind,
// deleteChat (incl. voiceChats by value and subagentParents parent-retained), meta +
// transaction rollback, garbage file, and loadKind copy isolation.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ChatStateCorruptError, chatStateDbPath, openChatStateBackend } from "../src/chats/chat-state-db.ts";

test("round-trip: put two kinds, loadKind deep-equal, persists across reopen", () => {
	const dir = mkdtempSync(join(tmpdir(), "chat-state-db-"));
	const dbPath = chatStateDbPath(dir);
	let backend = openChatStateBackend(dbPath);
	try {
		assert.equal(dbPath, join(dir, "chat-state.sqlite"));
		backend.put("chatModels", "1", { provider: "anthropic", modelId: "claude-haiku-5-5" });
		backend.put("thinking", "1", "high");
		assert.deepEqual(backend.loadKind("chatModels"), new Map([["1", { provider: "anthropic", modelId: "claude-haiku-5-5" }]]));
		assert.deepEqual(backend.loadKind("thinking"), new Map([["1", "high"]]));
		backend.close();
		backend = openChatStateBackend(dbPath);
		assert.deepEqual(backend.loadKind("chatModels"), new Map([["1", { provider: "anthropic", modelId: "claude-haiku-5-5" }]]));
		assert.deepEqual(backend.loadKind("thinking"), new Map([["1", "high"]]));
	} finally {
		backend.close();
	}
});

test("put(key, null) deletes the row, in loadKind and after reopen", () => {
	const dir = mkdtempSync(join(tmpdir(), "chat-state-db-"));
	const dbPath = chatStateDbPath(dir);
	let backend = openChatStateBackend(dbPath);
	try {
		backend.put("titles", "1", "Hello");
		backend.put("titles", "1", null);
		assert.equal(backend.loadKind("titles").has("1"), false);
		backend.close();
		backend = openChatStateBackend(dbPath);
		assert.deepEqual(backend.loadKind("titles"), new Map());
	} finally {
		backend.close();
	}
});

test("replaceKind drops stale keys not in the new map", () => {
	const dir = mkdtempSync(join(tmpdir(), "chat-state-db-"));
	const dbPath = chatStateDbPath(dir);
	const backend = openChatStateBackend(dbPath);
	try {
		backend.put("chatModels", "1", { provider: "anthropic", modelId: "m1" });
		backend.put("chatModels", "2", { provider: "anthropic", modelId: "m2" });
		backend.loadKind("chatModels");
		backend.replaceKind("chatModels", new Map([["2", { provider: "anthropic", modelId: "m2-new" }]]));
		assert.deepEqual(backend.loadKind("chatModels"), new Map([["2", { provider: "anthropic", modelId: "m2-new" }]]));
	} finally {
		backend.close();
	}
});

test("deleteChat cascades by chat_id: voiceChats by value, subagentParents parentId retained, hiddenChats tombstone excluded (B5b)", () => {
	const dir = mkdtempSync(join(tmpdir(), "chat-state-db-"));
	const dbPath = chatStateDbPath(dir);
	let backend = openChatStateBackend(dbPath);
	try {
		backend.put("chatModels", "1", { provider: "anthropic", modelId: "m1" });
		backend.put("chatModels", "2", { provider: "anthropic", modelId: "m2" });
		backend.put("titles", "1", "One");
		backend.put("voiceChats", "folderF", "1");
		backend.put("voiceChats", "folderG", "2");
		backend.put("subagentParents", "9", { role: "researcher", parentId: "1" });
		backend.put("hiddenChats", "1", true);
		backend.put("hiddenChats", "2", true);
		backend.loadKind("chatModels");
		backend.loadKind("titles");
		backend.loadKind("voiceChats");
		backend.loadKind("subagentParents");
		backend.loadKind("hiddenChats");
		backend.deleteChat(new Set());
		assert.equal(backend.loadKind("titles").has("1"), true, "empty deleteChat is a no-op");
		backend.deleteChat(new Set(["1"]));
		assert.deepEqual(backend.loadKind("chatModels"), new Map([["2", { provider: "anthropic", modelId: "m2" }]]));
		assert.deepEqual(backend.loadKind("titles"), new Map());
		assert.deepEqual(backend.loadKind("voiceChats"), new Map([["folderG", "2"]]));
		assert.deepEqual(backend.loadKind("subagentParents"), new Map([["9", { role: "researcher", parentId: "1" }]]));
		// B5b flip: hiddenChats rows are soft-hide tombstones deleteChat never removes
		// (excluded in the deleteChat SQL + cache sweep), so "1" survives here.
		assert.deepEqual(backend.loadKind("hiddenChats"), new Map([["1", true], ["2", true]]));
		backend.close();
		backend = openChatStateBackend(dbPath);
		assert.deepEqual(backend.loadKind("chatModels"), new Map([["2", { provider: "anthropic", modelId: "m2" }]]));
		assert.deepEqual(backend.loadKind("titles"), new Map());
		assert.deepEqual(backend.loadKind("voiceChats"), new Map([["folderG", "2"]]));
		assert.deepEqual(backend.loadKind("subagentParents"), new Map([["9", { role: "researcher", parentId: "1" }]]));
		assert.deepEqual(backend.loadKind("hiddenChats"), new Map([["1", true], ["2", true]]), "B5b flip: tombstone retained after reopen");
	} finally {
		backend.close();
	}
});

test("meta + transaction rollback: failed transaction commits neither put nor setMeta", () => {
	const dir = mkdtempSync(join(tmpdir(), "chat-state-db-"));
	const dbPath = chatStateDbPath(dir);
	const backend = openChatStateBackend(dbPath);
	try {
		backend.loadKind("titles");
		assert.throws(() => {
			backend.transaction(() => {
				backend.put("titles", "1", "Rolled back");
				backend.setMeta("migrated:titles", "1");
				throw new Error("boom");
			});
		}, /boom/);
		assert.equal(backend.loadKind("titles").has("1"), false);
		assert.equal(backend.getMeta("migrated:titles"), undefined);
		backend.transaction(() => {
			backend.put("titles", "1", "Committed");
			backend.setMeta("migrated:titles", "1");
		});
		assert.equal(backend.loadKind("titles").get("1"), "Committed");
		assert.equal(backend.getMeta("migrated:titles"), "1");
	} finally {
		backend.close();
	}
});

test("garbage file: open throws ChatStateCorruptError", () => {
	const dir = mkdtempSync(join(tmpdir(), "chat-state-db-"));
	const dbPath = chatStateDbPath(dir);
	writeFileSync(dbPath, "this is not a sqlite database at all, padding padding padding");
	assert.throws(() => openChatStateBackend(dbPath), ChatStateCorruptError);
});

test("loadKind copy isolation: mutating the returned map does not affect the cache", () => {
	const dir = mkdtempSync(join(tmpdir(), "chat-state-db-"));
	const dbPath = chatStateDbPath(dir);
	const backend = openChatStateBackend(dbPath);
	try {
		backend.put("titles", "1", "One");
		const first = backend.loadKind("titles");
		first.set("2", "Two");
		first.delete("1");
		assert.deepEqual(backend.loadKind("titles"), new Map([["1", "One"]]));
	} finally {
		backend.close();
	}
});

test("put/loadKind deep-copy values so caller mutation cannot poison the cache", () => {
	const dir = mkdtempSync(join(tmpdir(), "chat-state-db-"));
	const backend = openChatStateBackend(chatStateDbPath(dir));
	try {
		backend.loadKind("thinking"); // populate the cache first
		const value = { nested: { n: 1 } };
		backend.put("thinking", "1", value);
		value.nested.n = 42;
		assert.deepEqual(backend.loadKind("thinking").get("1"), { nested: { n: 1 } });
		const loaded = backend.loadKind("thinking").get("1") as { nested: { n: number } };
		loaded.nested.n = 99;
		assert.deepEqual(backend.loadKind("thinking").get("1"), { nested: { n: 1 } });
		assert.throws(() => backend.transaction(() => {
			const inner = backend.loadKind("thinking").get("1") as { nested: { n: number } };
			inner.nested.n = 7;
			backend.put("thinking", "1", inner);
			throw new Error("boom");
		}), /boom/);
		assert.deepEqual(backend.loadKind("thinking").get("1"), { nested: { n: 1 } });
	} finally {
		backend.close();
	}
});

test("replaceKind persists across reopen (stale keys gone from DB, not just cache)", () => {
	const dir = mkdtempSync(join(tmpdir(), "chat-state-db-"));
	const path = chatStateDbPath(dir);
	const backend = openChatStateBackend(path);
	try {
		backend.replaceKind("titles", new Map([["1", "One"], ["2", "Two"]]));
		backend.replaceKind("titles", new Map([["2", "Two v2"]]));
		backend.close();
		const reopened = openChatStateBackend(path);
		try {
			assert.deepEqual(reopened.loadKind("titles"), new Map([["2", "Two v2"]]));
		} finally {
			reopened.close();
		}
	} finally {
		backend.close();
	}
});

test("transaction rollback drops a kind first loaded inside the failed transaction", () => {
	const dir = mkdtempSync(join(tmpdir(), "chat-state-db-"));
	const backend = openChatStateBackend(chatStateDbPath(dir));
	try {
		backend.put("titles", "1", "Original"); // cache for titles not loaded yet
		assert.throws(() => backend.transaction(() => {
			backend.loadKind("titles");
			backend.put("titles", "1", "Changed");
			throw new Error("boom");
		}), /boom/);
		assert.equal(backend.loadKind("titles").get("1"), "Original");
	} finally {
		backend.close();
	}
});

test("nested transactions join the outer one (outer rollback undoes inner writes and deleteChat)", () => {
	const dir = mkdtempSync(join(tmpdir(), "chat-state-db-"));
	const backend = openChatStateBackend(chatStateDbPath(dir));
	try {
		backend.put("titles", "1", "A");
		assert.throws(() => backend.transaction(() => {
			backend.transaction(() => backend.put("titles", "1", "B"));
			throw new Error("outer");
		}), /outer/);
		assert.equal(backend.loadKind("titles").get("1"), "A");
		backend.transaction(() => {
			backend.transaction(() => backend.put("titles", "1", "C"));
		});
		assert.equal(backend.loadKind("titles").get("1"), "C");
		assert.throws(() => backend.transaction(() => {
			backend.deleteChat(new Set(["1"]));
			throw new Error("outer");
		}), /outer/);
		assert.equal(backend.loadKind("titles").get("1"), "C");
	} finally {
		backend.close();
	}
});

test("operations after close throw a named error; close is idempotent", () => {
	const dir = mkdtempSync(join(tmpdir(), "chat-state-db-"));
	const backend = openChatStateBackend(chatStateDbPath(dir));
	try {
		backend.put("titles", "1", "A");
		backend.loadKind("titles");
		backend.close();
		assert.throws(() => backend.loadKind("titles"), /closed/);
		assert.throws(() => backend.put("titles", "2", "B"), /closed/);
		assert.throws(() => backend.deleteChat(new Set()), /closed/);
		assert.throws(() => backend.getMeta("k"), /closed/);
		assert.throws(() => backend.setMeta("k", "v"), /closed/);
		assert.throws(() => backend.transaction(() => 1), /closed/);
		backend.close();
	} finally {
		backend.close();
	}
});

test("unparseable row JSON is skipped, valid rows still load", () => {
	const dir = mkdtempSync(join(tmpdir(), "chat-state-db-"));
	const path = chatStateDbPath(dir);
	const raw = new DatabaseSync(path);
	try {
		raw.exec("CREATE TABLE chat_state(kind TEXT NOT NULL, key TEXT NOT NULL, chat_id TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY(kind, key))");
		const insert = raw.prepare("INSERT INTO chat_state(kind, key, chat_id, value) VALUES (?, ?, ?, ?)");
		insert.run("titles", "1", "1", JSON.stringify("Good"));
		insert.run("titles", "2", "2", "not-json{");
	} finally {
		raw.close();
	}
	const backend = openChatStateBackend(path);
	try {
		const loaded = backend.loadKind("titles");
		assert.equal(loaded.get("1"), "Good");
		assert.equal(loaded.has("2"), false);
	} finally {
		backend.close();
	}
});

test("voiceChats non-string values and unserializable values are rejected before any write", () => {
	const dir = mkdtempSync(join(tmpdir(), "chat-state-db-"));
	const backend = openChatStateBackend(chatStateDbPath(dir));
	try {
		assert.throws(() => backend.put("voiceChats", "folderF", 123), TypeError);
		assert.throws(() => backend.replaceKind("voiceChats", new Map<string, unknown>([["folderF", 123]])), TypeError);
		assert.throws(() => backend.put("titles", "9", undefined), TypeError);
		assert.equal(backend.loadKind("voiceChats").size, 0);
		assert.equal(backend.loadKind("titles").has("9"), false);
	} finally {
		backend.close();
	}
});

test("caught nested replaceKind failure leaves cache == DB after the outer commit", () => {
	const dir = mkdtempSync(join(tmpdir(), "chat-state-db-"));
	const path = chatStateDbPath(dir);
	const backend = openChatStateBackend(path);
	try {
		backend.replaceKind("titles", new Map([["1", { x: 1 }]]));
		backend.loadKind("titles");
		backend.transaction(() => {
			assert.throws(() => backend.replaceKind("titles", new Map<string, unknown>([["2", { x: 2 }], ["3", undefined]])), TypeError);
		});
		assert.deepEqual(backend.loadKind("titles"), new Map([["1", { x: 1 }]]));
		backend.close();
		const reopened = openChatStateBackend(path);
		try {
			assert.deepEqual(reopened.loadKind("titles"), new Map([["1", { x: 1 }]]));
		} finally {
			reopened.close();
		}
	} finally {
		backend.close();
	}
});
