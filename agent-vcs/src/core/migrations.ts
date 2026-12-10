/**
 * Ordered SQLite migrations (docs/AGENT-VCS.md, "SQLite schema (version 1)").
 * Each migration above `meta.schema_version` runs in its own transaction.
 * Migration 1 is the plan schema copied exactly (the three PRAGMAs live in
 * db.ts because they are connection settings, not schema).
 */
import type { DatabaseSync } from "node:sqlite";

export interface Migration {
  version: number;
  sql: string;
}

/** Run fn inside BEGIN IMMEDIATE ... COMMIT; rollback and rethrow on error. */
export function withTx<T>(db: DatabaseSync, fn: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (err) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // No active transaction (e.g. BEGIN itself failed); surface the
      // original error, which is the actionable one.
    }
    throw err;
  }
}

function tableExists(db: DatabaseSync, name: string): boolean {
  const row = db
    .prepare("SELECT 1 AS one FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(name) as { one: number } | undefined;
  return row !== undefined;
}

/** Current schema version; 0 when the meta table does not exist yet. */
export function getSchemaVersion(db: DatabaseSync): number {
  if (!tableExists(db, "meta")) return 0;
  const row = db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get() as
    | { value: string }
    | undefined;
  if (row === undefined) return 0;
  const version = Number(row.value);
  if (!Number.isSafeInteger(version) || version < 0) {
    throw new Error(`corrupt meta.schema_version: ${JSON.stringify(row.value)}`);
  }
  return version;
}

const MIGRATION_1_SQL = `
CREATE TABLE meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE blobs (
  hash       TEXT PRIMARY KEY,
  size       INTEGER NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE workspaces (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  name             TEXT NOT NULL UNIQUE,
  actor            TEXT NOT NULL,
  path             TEXT NOT NULL,
  base_snapshot_id INTEGER REFERENCES snapshots(id),
  status           TEXT NOT NULL CHECK (status IN ('active','landed','abandoned')),
  created_at       TEXT NOT NULL
);

CREATE TABLE operations (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  workspace_id INTEGER NOT NULL REFERENCES workspaces(id),
  actor        TEXT NOT NULL,
  ts           TEXT NOT NULL,
  kind         TEXT NOT NULL CHECK (kind IN ('write','delete')),
  path         TEXT NOT NULL,
  mode         TEXT,
  old_hash     TEXT REFERENCES blobs(hash),
  new_hash     TEXT REFERENCES blobs(hash),
  source       TEXT NOT NULL CHECK (source IN ('tool','scan')),
  session_id   TEXT,
  entry_id     TEXT,
  tool_name    TEXT,
  tool_call_id TEXT
);
CREATE INDEX operations_path    ON operations(path, id);
CREATE INDEX operations_session ON operations(session_id, entry_id);
CREATE INDEX operations_ws      ON operations(workspace_id, id);

CREATE TABLE snapshots (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  workspace_id  INTEGER REFERENCES workspaces(id),
  manifest_hash TEXT NOT NULL REFERENCES blobs(hash),
  parent_id     INTEGER REFERENCES snapshots(id),
  last_op_id    INTEGER REFERENCES operations(id),
  label         TEXT,
  session_id    TEXT,
  entry_id      TEXT,
  created_at    TEXT NOT NULL
);

CREATE TABLE refs (
  name        TEXT PRIMARY KEY,
  snapshot_id INTEGER NOT NULL REFERENCES snapshots(id),
  updated_at  TEXT NOT NULL
);

CREATE TABLE landings (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  workspace_id       INTEGER NOT NULL REFERENCES workspaces(id),
  snapshot_id        INTEGER NOT NULL REFERENCES snapshots(id),
  base_snapshot_id   INTEGER NOT NULL REFERENCES snapshots(id),
  status             TEXT NOT NULL CHECK (status IN
                       ('queued','merging','testing','landed','conflict','failed')),
  result_snapshot_id INTEGER REFERENCES snapshots(id),
  detail             TEXT,
  test_log_hash      TEXT REFERENCES blobs(hash),
  created_at         TEXT NOT NULL,
  finished_at        TEXT
);
`;

const MIGRATION_2_SQL = `
CREATE TABLE git_exports (
  snapshot_id INTEGER PRIMARY KEY REFERENCES snapshots(id),
  commit_sha  TEXT NOT NULL,
  pushed_at   TEXT
);
`;

/** Append new migrations here; never edit a shipped migration. */
export const MIGRATIONS: readonly Migration[] = [
  { version: 1, sql: MIGRATION_1_SQL },
  { version: 2, sql: MIGRATION_2_SQL },
];

/** Run every migration above the current schema_version, each in one tx. */
export function runMigrations(db: DatabaseSync): number {
  let version = getSchemaVersion(db);
  for (const migration of MIGRATIONS) {
    if (migration.version <= version) continue;
    if (migration.version !== version + 1) {
      throw new Error(
        `migration gap: at version ${version}, next migration is ${migration.version}`,
      );
    }
    withTx(db, () => {
      db.exec(migration.sql);
      db.prepare(
        "INSERT INTO meta (key, value) VALUES ('schema_version', ?) " +
          "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      ).run(String(migration.version));
    });
    version = migration.version;
  }
  return version;
}
