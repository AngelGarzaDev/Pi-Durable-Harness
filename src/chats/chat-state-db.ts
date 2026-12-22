// Arch B1 (docs/agents/PLAN.md) — synchronous SQLite ChatStateBackend, unwired (no callers yet).
// One chat_state row per (kind, key). chat_id mirrors key for every kind except voiceChats,
// where key is the folder id and chat_id is the chat id held in the value, so deleteChat
// can cascade across kinds by chat id alone (subagentParents rows keyed by child id survive
// a parent delete, because their chat_id is the child key, not value.parentId). hiddenChats
// rows are soft-hide tombstones deleteChat never removes.
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";

export const CHAT_STATE_KINDS = [
	"chatModels",
	"thinking",
	"reviews",
	"keepGoing",
	"billionContext",
	"delegates",
	"delegateBudgets",
	"explicitStops",
	"codemodeNarrowed",
	"titles",
	"chatInstructions",
	"hiddenChats",
	"chatActivity",
	"subagentParents",
	"chatFolders",
	"voiceChats",
] as const;
export type ChatStateKind = (typeof CHAT_STATE_KINDS)[number];

export class ChatStateCorruptError extends Error {
	readonly cause: unknown;
	constructor(message: string, cause?: unknown) {
		super(message);
		this.name = "ChatStateCorruptError";
		this.cause = cause;
	}
}

export interface ChatStateBackend {
	loadKind(kind: ChatStateKind): Map<string, unknown>;
	put(kind: ChatStateKind, key: string, value: unknown | null): void;
	replaceKind(kind: ChatStateKind, entries: ReadonlyMap<string, unknown>): void;
	// Deletes every kind's rows for the chats except hiddenChats: hiddenChats rows are
	// soft-hide tombstones deleteChat never removes.
	deleteChat(chatIds: ReadonlySet<string>): void;
	getMeta(key: string): string | undefined;
	setMeta(key: string, value: string): void;
	transaction<T>(fn: () => T): T;
	close(): void;
}

export function chatStateDbPath(dataDir: string): string {
	return join(dataDir, "chat-state.sqlite");
}

function chatIdFor(kind: ChatStateKind, key: string, value: unknown): string {
	return kind === "voiceChats" ? (typeof value === "string" ? value : "") : key;
}

// Cached values are JSON-safe by construction (parsed from the serialized text at write
// time), so a JSON round-trip is a faithful deep clone at every cache boundary.
function cloneJsonValue(value: unknown): unknown {
	return value === undefined ? value : JSON.parse(JSON.stringify(value));
}

class SqliteChatStateBackend implements ChatStateBackend {
	private readonly caches = new Map<ChatStateKind, Map<string, unknown>>();
	private txnDepth = 0;
	private closed = false;

	constructor(private readonly db: DatabaseSync) {}

	private assertOpen(): void {
		if (this.closed) throw new Error("chat-state-db: backend is closed");
	}

	loadKind(kind: ChatStateKind): Map<string, unknown> {
		this.assertOpen();
		let cache = this.caches.get(kind);
		if (!cache) {
			cache = new Map<string, unknown>();
			const rows = this.db.prepare("SELECT key, value FROM chat_state WHERE kind = ?").all(kind);
			for (const row of rows) {
				const key = String(row.key);
				try {
					cache.set(key, JSON.parse(String(row.value)));
				} catch {
					console.warn("chat-state-db: skipping unparseable row kind=" + kind + " key=" + key);
				}
			}
			this.caches.set(kind, cache);
		}
		return new Map([...cache].map(([key, value]) => [key, cloneJsonValue(value)]));
	}

	put(kind: ChatStateKind, key: string, value: unknown | null): void {
		this.assertOpen();
		let parsed: unknown;
		if (value === null) {
			this.db.prepare("DELETE FROM chat_state WHERE kind = ? AND key = ?").run(kind, key);
		} else {
			if (kind === "voiceChats" && typeof value !== "string") {
				throw new TypeError("chat-state-db: voiceChats values must be chat id strings (kind=" + kind + " key=" + key + ")");
			}
			const text = JSON.stringify(value);
			if (typeof text !== "string") {
				throw new TypeError("chat-state-db: value is not JSON-serializable (kind=" + kind + " key=" + key + ")");
			}
			parsed = JSON.parse(text);
			this.db
				.prepare("INSERT INTO chat_state(kind, key, chat_id, value) VALUES (?, ?, ?, ?) ON CONFLICT(kind, key) DO UPDATE SET chat_id = excluded.chat_id, value = excluded.value")
				.run(kind, key, chatIdFor(kind, key, value), text);
		}
		const cache = this.caches.get(kind);
		if (cache) {
			if (value === null) cache.delete(key);
			else cache.set(key, parsed);
		}
	}

	replaceKind(kind: ChatStateKind, entries: ReadonlyMap<string, unknown>): void {
		this.assertOpen();
		// Serialize + validate everything before touching the DB/cache, so a bad entry
		// cannot leave a half-applied replacement behind.
		const prepared: { key: string; chatId: string; text: string; value: unknown }[] = [];
		for (const [key, value] of entries) {
			if (kind === "voiceChats" && typeof value !== "string") {
				throw new TypeError("chat-state-db: voiceChats values must be chat id strings (kind=" + kind + " key=" + key + ")");
			}
			const text = JSON.stringify(value);
			if (typeof text !== "string") {
				throw new TypeError("chat-state-db: value is not JSON-serializable (kind=" + kind + " key=" + key + ")");
			}
			prepared.push({ key, chatId: chatIdFor(kind, key, value), text, value: JSON.parse(text) });
		}
		this.transaction(() => {
			// Drop the cache entry first: if a mid-loop failure is caught by an outer
			// transaction that then commits, the next loadKind re-reads the DB instead
			// of serving the stale pre-replacement map. A top-level rollback restores
			// the snapshot taken by transaction().
			this.caches.delete(kind);
			this.db.prepare("DELETE FROM chat_state WHERE kind = ?").run(kind);
			const insert = this.db.prepare("INSERT INTO chat_state(kind, key, chat_id, value) VALUES (?, ?, ?, ?)");
			for (const row of prepared) {
				insert.run(kind, row.key, row.chatId, row.text);
			}
			this.caches.set(kind, new Map(prepared.map((row) => [row.key, row.value])));
		});
	}

	deleteChat(chatIds: ReadonlySet<string>): void {
		this.assertOpen();
		if (chatIds.size === 0) return;
		const ids = [...chatIds];
		this.transaction(() => {
			// Chunk at 500 placeholders per statement (SQLite variable limit), all inside
			// the single transaction wrapping this loop. hiddenChats rows are soft-hide tombstones
			// deleteChat never removes, so they are excluded here in the SQL itself.
			for (let offset = 0; offset < ids.length; offset += 500) {
				const chunk = ids.slice(offset, offset + 500);
				const placeholders = chunk.map(() => "?").join(", ");
				this.db.prepare("DELETE FROM chat_state WHERE chat_id IN (" + placeholders + ") AND kind <> 'hiddenChats'").run(...chunk);
			}
		});
		for (const [kind, cache] of this.caches) {
			if (kind === "hiddenChats") continue;
			for (const [key, value] of [...cache]) {
				if (chatIds.has(chatIdFor(kind, key, value))) cache.delete(key);
			}
		}
	}

	getMeta(key: string): string | undefined {
		this.assertOpen();
		const row = this.db.prepare("SELECT value FROM chat_state_meta WHERE key = ?").get(key);
		if (!row) return undefined;
		return typeof row.value === "string" ? row.value : String(row.value);
	}

	setMeta(key: string, value: string): void {
		this.assertOpen();
		this.db
			.prepare("INSERT INTO chat_state_meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
			.run(key, value);
	}

	transaction<T>(fn: () => T): T {
		this.assertOpen();
		if (this.txnDepth > 0) return fn();
		// Snapshot loaded caches so a rollback cannot leave cache entries the DB no longer has;
		// kinds first loaded inside the transaction are dropped again on rollback.
		const snapshot = new Map<ChatStateKind, Map<string, unknown>>();
		for (const [kind, cache] of this.caches) snapshot.set(kind, new Map(cache));
		this.txnDepth++;
		let begun = false;
		try {
			this.db.exec("BEGIN IMMEDIATE");
			begun = true;
			const result = fn();
			this.db.exec("COMMIT");
			return result;
		} catch (error) {
			if (begun) {
				try {
					this.db.exec("ROLLBACK");
				} catch {
					// Best-effort: COMMIT may already have ended the transaction. The original error wins.
				}
				this.caches.clear();
				for (const [kind, cache] of snapshot) this.caches.set(kind, new Map(cache));
			}
			throw error;
		} finally {
			this.txnDepth--;
		}
	}

	close(): void {
		if (this.closed) return;
		this.closed = true;
		this.db.close();
	}
}

export function openChatStateBackend(path: string): ChatStateBackend {
	if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
	let db: DatabaseSync | undefined;
	try {
		db = new DatabaseSync(path, { timeout: 5000 });
		db.exec("PRAGMA journal_mode=DELETE");
		db.exec("PRAGMA synchronous=FULL");
		db.exec("CREATE TABLE IF NOT EXISTS chat_state(kind TEXT NOT NULL, key TEXT NOT NULL, chat_id TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY(kind, key))");
		db.exec("CREATE INDEX IF NOT EXISTS chat_state_chat_idx ON chat_state(chat_id)");
		db.exec("CREATE TABLE IF NOT EXISTS chat_state_meta(key TEXT PRIMARY KEY, value TEXT NOT NULL)");
		return new SqliteChatStateBackend(db);
	} catch (error) {
		if (db) {
			try {
				db.close();
			} catch {
				// Best-effort: closing a failed open must not mask the underlying failure.
			}
		}
		throw new ChatStateCorruptError(error instanceof Error ? error.message : String(error), error);
	}
}
