import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { initStore, openStoreDatabase } from "../src/core/db.js";
import { getSchemaVersion, runMigrations, withTx } from "../src/core/migrations.js";

const TABLES = ["meta", "blobs", "workspaces", "operations", "snapshots", "refs", "landings"];

describe("store database (T1.2)", () => {
  let store: string;

  beforeEach(() => {
    store = mkdtempSync(join(tmpdir(), "avc-db-test-"));
  });

  afterEach(() => {
    rmSync(store, { recursive: true, force: true });
  });

  it("initStore creates store/blobs/tmp and the database at schema 2", () => {
    const result = initStore(store);
    expect(result.schemaVersion).toBe(2);
    expect(existsSync(join(store, "avc.db"))).toBe(true);
    expect(existsSync(join(store, "blobs"))).toBe(true);
    expect(existsSync(join(store, "tmp"))).toBe(true);
  });

  it("running initStore twice succeeds and leaves schema_version at 2", () => {
    initStore(store);
    const again = initStore(store);
    expect(again.schemaVersion).toBe(2);
    const db = openStoreDatabase(store);
    try {
      expect(getSchemaVersion(db)).toBe(2);
    } finally {
      db.close();
    }
  });

  it("all seven tables exist", () => {
    initStore(store);
    const db = openStoreDatabase(store);
    try {
      const rows = db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all() as { name: string }[];
      const names = new Set(rows.map((r) => r.name));
      for (const table of TABLES) expect(names.has(table), table).toBe(true);
    } finally {
      db.close();
    }
  });

  it("pragmas: foreign_keys on, journal_mode wal, busy_timeout 5000", () => {
    const db = openStoreDatabase(store);
    try {
      const fk = db.prepare("PRAGMA foreign_keys").get() as { foreign_keys: number };
      expect(fk.foreign_keys).toBe(1);
      const jm = db.prepare("PRAGMA journal_mode").get() as { journal_mode: string };
      expect(jm.journal_mode).toBe("wal");
      const bt = db.prepare("PRAGMA busy_timeout").get() as { timeout: number };
      expect(bt.timeout).toBe(5000);
    } finally {
      db.close();
    }
  });

  it("inserting an operation that points to an unknown blob fails (foreign keys on)", () => {
    const db = openStoreDatabase(store);
    try {
      const ws = db
        .prepare(
          "INSERT INTO workspaces (name, actor, path, status, created_at) VALUES (?, ?, ?, 'active', ?)",
        )
        .run("ws1", "agent_a", "/tmp/ws1", "2026-12-10T00:00:00Z");
      const workspaceId = Number(ws.lastInsertRowid);
      expect(() =>
        db
          .prepare(
            "INSERT INTO operations (workspace_id, actor, ts, kind, path, mode, new_hash, source) " +
              "VALUES (?, 'agent_a', '2026-12-10T00:00:00Z', 'write', 'a.txt', '644', ?, 'scan')",
          )
          .run(workspaceId, "0".repeat(64)),
      ).toThrow(/FOREIGN KEY/i);
    } finally {
      db.close();
    }
  });

  it("runMigrations is a no-op once at head", () => {
    const db = openStoreDatabase(store);
    try {
      expect(runMigrations(db)).toBe(2);
      expect(runMigrations(db)).toBe(2);
    } finally {
      db.close();
    }
  });

  it("withTx rolls back when fn throws", () => {
    const db = openStoreDatabase(store);
    try {
      expect(() =>
        withTx(db, () => {
          db.prepare("INSERT INTO meta (key, value) VALUES ('probe', 'x')").run();
          throw new Error("boom");
        }),
      ).toThrow("boom");
      const row = db.prepare("SELECT value FROM meta WHERE key = 'probe'").get();
      expect(row).toBeUndefined();
    } finally {
      db.close();
    }
  });
});
