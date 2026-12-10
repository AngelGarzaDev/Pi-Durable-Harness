/**
 * Store database access (docs/AGENT-VCS.md T1.2). The store database is
 * `$AVC_STORE/avc.db`, opened through the built-in node:sqlite (amendment:
 * no better-sqlite3). Opening applies the three pragmas and runs migrations,
 * so any caller gets a current-version database.
 */
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { runMigrations } from "./migrations.js";

export type AvcDb = DatabaseSync;

export function storeDbPath(storeDir: string): string {
  return join(storeDir, "avc.db");
}

/** Open (creating if needed) the store database and migrate it to head. */
export function openStoreDatabase(storeDir: string): AvcDb {
  const db = new DatabaseSync(storeDbPath(storeDir));
  try {
    db.exec("PRAGMA journal_mode = WAL");
    db.exec("PRAGMA foreign_keys = ON");
    db.exec("PRAGMA busy_timeout = 5000");
    runMigrations(db);
    return db;
  } catch (err) {
    db.close();
    throw err;
  }
}

export interface InitStoreResult {
  store: string;
  schemaVersion: number;
}

/**
 * `avc init-store`: create `$AVC_STORE`, `blobs/` and `tmp/`, and the
 * database. Safe to run twice: directories are created recursively and
 * migrations are already at head the second time.
 */
export function initStore(storeDir: string): InitStoreResult {
  mkdirSync(storeDir, { recursive: true });
  mkdirSync(join(storeDir, "blobs"), { recursive: true });
  mkdirSync(join(storeDir, "tmp"), { recursive: true });
  const db = openStoreDatabase(storeDir);
  try {
    const row = db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get() as
      | { value: string }
      | undefined;
    return { store: storeDir, schemaVersion: Number(row?.value ?? "0") };
  } finally {
    db.close();
  }
}
