/**
 * Import, workspaces, snapshots and refs (docs/AGENT-VCS.md T1.5, plus
 * the shared helpers later tasks build on).
 *
 * A workspace row is created with `base_snapshot_id` = the then-current
 * `main` snapshot; its first snapshot (parent = that main snapshot)
 * carries main's manifest, and `.avc/state` starts from that snapshot
 * with size/mtime filled by stat on the materialized files (no hashing
 * of freshly written files). Moving `main` is always the compare-and-
 * swap in `casRef` — callers check the boolean.
 */
import {
  existsSync,
  readdirSync,
  statSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { getBlob, putBlob } from "./blobs.js";
import { openStoreDatabase, type AvcDb } from "./db.js";
import { notFoundError, usageError } from "./errors.js";
import { materialize } from "./materialize.js";
import { parseManifest, serializeManifest, type ManifestEntry } from "./manifest.js";
import { withTx } from "./migrations.js";
import { scanTree, type ScanResult } from "./scan.js";
import {
  readWorkspaceName,
  stateFilesFromEntries,
  writeState,
  writeWorkspaceName,
  type WorkspaceState,
} from "./state.js";

export const WORKSPACE_NAME_RE = /^[a-z0-9][a-z0-9-]{0,40}$/;

export function nowIso(): string {
  return new Date().toISOString();
}

export function assertValidWorkspaceName(name: string): void {
  if (!WORKSPACE_NAME_RE.test(name)) {
    throw usageError(
      `invalid workspace name ${JSON.stringify(name)} (want ^[a-z0-9][a-z0-9-]{0,40}$)`,
    );
  }
}

export interface WorkspaceRow {
  id: number;
  name: string;
  actor: string;
  path: string;
  base_snapshot_id: number | null;
  status: string;
  created_at: string;
}

export interface SnapshotRow {
  id: number;
  workspace_id: number | null;
  manifest_hash: string;
  parent_id: number | null;
  last_op_id: number | null;
  label: string | null;
  session_id: string | null;
  entry_id: string | null;
  created_at: string;
}

export interface RefRow {
  name: string;
  snapshot_id: number;
  updated_at: string;
}

export function getWorkspaceByName(db: AvcDb, name: string): WorkspaceRow | null {
  const row = db
    .prepare("SELECT * FROM workspaces WHERE name = ?")
    .get(name) as WorkspaceRow | undefined;
  return row ?? null;
}

export function listWorkspaceRows(db: AvcDb): WorkspaceRow[] {
  return db.prepare("SELECT * FROM workspaces ORDER BY id").all() as unknown as WorkspaceRow[];
}

export function getSnapshot(db: AvcDb, id: number): SnapshotRow | null {
  const row = db.prepare("SELECT * FROM snapshots WHERE id = ?").get(id) as
    | SnapshotRow
    | undefined;
  return row ?? null;
}

export function getSnapshotOrThrow(db: AvcDb, id: number): SnapshotRow {
  const row = getSnapshot(db, id);
  if (row === null) throw notFoundError(`snapshot not found: ${id}`, "snapshot_not_found");
  return row;
}

export function getRef(db: AvcDb, name: string): RefRow | null {
  const row = db.prepare("SELECT * FROM refs WHERE name = ?").get(name) as RefRow | undefined;
  return row ?? null;
}

export function latestSnapshotForWorkspace(db: AvcDb, workspaceId: number): SnapshotRow | null {
  const row = db
    .prepare(
      "SELECT * FROM snapshots WHERE workspace_id = ? ORDER BY id DESC LIMIT 1",
    )
    .get(workspaceId) as SnapshotRow | undefined;
  return row ?? null;
}

export interface InsertSnapshotOpts {
  workspaceId: number | null;
  manifestHash: string;
  parentId: number | null;
  lastOpId: number | null;
  label?: string | null;
  sessionId?: string | null;
  entryId?: string | null;
}

export function insertSnapshot(db: AvcDb, opts: InsertSnapshotOpts): number {
  const info = db
    .prepare(
      "INSERT INTO snapshots (workspace_id, manifest_hash, parent_id, last_op_id, label, session_id, entry_id, created_at) " +
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .run(
      opts.workspaceId,
      opts.manifestHash,
      opts.parentId,
      opts.lastOpId,
      opts.label ?? null,
      opts.sessionId ?? null,
      opts.entryId ?? null,
      nowIso(),
    );
  return Number(info.lastInsertRowid);
}

/** Upsert a ref unconditionally (import / force paths only). */
export function setRef(db: AvcDb, name: string, snapshotId: number): void {
  db.prepare(
    "INSERT INTO refs (name, snapshot_id, updated_at) VALUES (?, ?, ?) " +
      "ON CONFLICT(name) DO UPDATE SET snapshot_id = excluded.snapshot_id, updated_at = excluded.updated_at",
  ).run(name, snapshotId, nowIso());
}

/**
 * Compare-and-swap a ref: move it only if it still points at
 * `expectedSnapshotId`. Returns true iff exactly one row changed.
 */
export function casRef(db: AvcDb, name: string, expectedSnapshotId: number, nextSnapshotId: number): boolean {
  const info = db
    .prepare("UPDATE refs SET snapshot_id = ?, updated_at = ? WHERE name = ? AND snapshot_id = ?")
    .run(nextSnapshotId, nowIso(), name, expectedSnapshotId);
  return Number(info.changes) === 1;
}

export function entriesForManifestHash(storeDir: string, manifestHash: string): ManifestEntry[] {
  return parseManifest(getBlob(storeDir, manifestHash).toString("utf8"));
}

export function entriesForSnapshot(storeDir: string, snapshot: SnapshotRow): ManifestEntry[] {
  return entriesForManifestHash(storeDir, snapshot.manifest_hash);
}

/** Resolve a snapshot argument: numeric id, or a ref name such as `main`. */
export function resolveSnapshot(db: AvcDb, arg: string): SnapshotRow {
  if (/^\d+$/.test(arg)) {
    return getSnapshotOrThrow(db, Number(arg));
  }
  const ref = getRef(db, arg);
  if (ref === null) {
    throw notFoundError(`snapshot not found: ${arg}`, "snapshot_not_found");
  }
  return getSnapshotOrThrow(db, ref.snapshot_id);
}

export interface ImportResult {
  snapshotId: number;
  manifestHash: string;
  fileCount: number;
  oversize: string[];
  dir: string;
}

export interface ImportOpts {
  force?: boolean;
  gitSha?: string | null;
  maxFileBytes?: number;
}

/**
 * `avc import`: scan a directory (storing blobs), make it the first
 * snapshot of main. Refuses when `main` already exists unless `force`.
 * (--git-sha is recorded in meta here; migration 2 / git_exports, which
 * formally record snapshot-to-commit, lands with T3.6.)
 */
export function importTree(storeDir: string, dir: string, opts: ImportOpts = {}): ImportResult {
  const rootAbs = resolve(dir);
  if (!existsSync(rootAbs) || !statSync(rootAbs).isDirectory()) {
    throw notFoundError(`import directory not found: ${rootAbs}`, "dir_not_found");
  }
  const scan: ScanResult = scanTree(rootAbs, {
    storeDir,
    ...(opts.maxFileBytes !== undefined ? { maxFileBytes: opts.maxFileBytes } : {}),
  });
  const entries = scan.entries.map((e) => ({ mode: e.mode, hash: e.hash, path: e.path }));
  const manifestHash = putBlob(storeDir, Buffer.from(serializeManifest(entries), "utf8"));

  const db = openStoreDatabase(storeDir);
  try {
    const existing = getRef(db, "main");
    if (existing !== null && opts.force !== true) {
      throw usageError("main already exists (use --force to re-import)");
    }
    const snapshotId = withTx(db, () => {
      const id = insertSnapshot(db, {
        workspaceId: null,
        manifestHash,
        parentId: null,
        lastOpId: null,
        label: "import",
      });
      setRef(db, "main", id);
      if (opts.gitSha) {
        db.prepare(
          "INSERT INTO meta (key, value) VALUES ('main_git_sha', ?) " +
            "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        ).run(opts.gitSha);
        db.prepare(
          "INSERT INTO git_exports (snapshot_id, commit_sha, pushed_at) VALUES (?, ?, NULL) " +
            "ON CONFLICT(snapshot_id) DO UPDATE SET commit_sha = excluded.commit_sha",
        ).run(id, opts.gitSha);
      }
      return id;
    });
    return {
      snapshotId,
      manifestHash,
      fileCount: entries.length,
      oversize: scan.oversize,
      dir: rootAbs,
    };
  } finally {
    db.close();
  }
}

export interface CreateWorkspaceOpts {
  name: string;
  actor: string;
  path: string;
}

export interface CreateWorkspaceResult {
  workspace: WorkspaceRow;
  snapshotId: number;
  baseSnapshotId: number;
  manifestHash: string;
  fileCount: number;
  state: WorkspaceState;
}

/**
 * `avc ws create`: register a workspace based on current main and
 * materialize main's files into the directory (missing or empty only).
 */
export function createWorkspace(storeDir: string, opts: CreateWorkspaceOpts): CreateWorkspaceResult {
  assertValidWorkspaceName(opts.name);
  const dirAbs = resolve(opts.path);

  const db = openStoreDatabase(storeDir);
  let mainRef: RefRow | null;
  let mainSnapshot: SnapshotRow | null;
  try {
    if (getWorkspaceByName(db, opts.name) !== null) {
      throw usageError(`workspace already exists: ${opts.name}`);
    }
    mainRef = getRef(db, "main");
    if (mainRef === null) {
      throw notFoundError("main does not exist yet (run avc import first)", "main_not_found");
    }
    mainSnapshot = getSnapshotOrThrow(db, mainRef.snapshot_id);
  } finally {
    db.close();
  }

  if (existsSync(dirAbs)) {
    const stat = statSync(dirAbs);
    if (!stat.isDirectory()) {
      throw usageError(`workspace path exists and is not a directory: ${dirAbs}`);
    }
    if (readdirSync(dirAbs).length > 0) {
      throw usageError(`workspace directory is not empty: ${dirAbs}`);
    }
  }

  const entries = entriesForSnapshot(storeDir, mainSnapshot);
  materialize(storeDir, entries, dirAbs);
  writeWorkspaceName(dirAbs, opts.name);
  const files = stateFilesFromEntries(dirAbs, entries);

  const db2 = openStoreDatabase(storeDir);
  try {
    const created = withTx(db2, () => {
      const info = db2
        .prepare(
          "INSERT INTO workspaces (name, actor, path, base_snapshot_id, status, created_at) VALUES (?, ?, ?, ?, 'active', ?)",
        )
        .run(opts.name, opts.actor, dirAbs, mainSnapshot.id, nowIso());
      const workspaceId = Number(info.lastInsertRowid);
      const snapshotId = insertSnapshot(db2, {
        workspaceId,
        manifestHash: mainSnapshot.manifest_hash,
        parentId: mainSnapshot.id,
        lastOpId: null,
        label: "base",
      });
      const row = getWorkspaceByName(db2, opts.name);
      if (row === null) throw new Error("workspace row missing after insert");
      return { row, snapshotId };
    });
    const state: WorkspaceState = {
      snapshotId: created.snapshotId,
      lastOpId: null,
      files,
    };
    writeState(dirAbs, state);
    return {
      workspace: created.row,
      snapshotId: created.snapshotId,
      baseSnapshotId: mainSnapshot.id,
      manifestHash: mainSnapshot.manifest_hash,
      fileCount: entries.length,
      state,
    };
  } finally {
    db2.close();
  }
}

export interface ResolvedWorkspace {
  name: string;
  path: string;
  workspace: WorkspaceRow;
}

/**
 * Find the workspace for a command: `--ws <name>` (path from the
 * database), else walk up from `cwd` to a `.avc/workspace` file.
 */
export function resolveWorkspace(
  storeDir: string,
  opts: { wsName?: string | null; cwd?: string } = {},
): ResolvedWorkspace {
  const db = openStoreDatabase(storeDir);
  try {
    if (opts.wsName) {
      const row = getWorkspaceByName(db, opts.wsName);
      if (row === null) {
        throw notFoundError(`workspace not found: ${opts.wsName}`, "workspace_not_found");
      }
      return { name: row.name, path: resolve(row.path), workspace: row };
    }
    let dir = resolve(opts.cwd ?? process.cwd());
    for (;;) {
      const name = readWorkspaceName(dir);
      if (name !== null) {
        const row = getWorkspaceByName(db, name);
        if (row === null) {
          throw notFoundError(
            `${join(dir, ".avc", "workspace")} names ${JSON.stringify(name)} but the store has no such workspace`,
            "workspace_not_found",
          );
        }
        return { name: row.name, path: resolve(row.path), workspace: row };
      }
      const parent = dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
    throw usageError("not in a workspace (no .avc/workspace found walking up; use --ws <name>)");
  } finally {
    db.close();
  }
}

/** `avc ws abandon`: mark a workspace abandoned. */
export function abandonWorkspace(storeDir: string, name: string): WorkspaceRow {
  const db = openStoreDatabase(storeDir);
  try {
    return withTx(db, () => {
      const row = getWorkspaceByName(db, name);
      if (row === null) {
        throw notFoundError(`workspace not found: ${name}`, "workspace_not_found");
      }
      if (row.status === "abandoned") {
        throw usageError(`workspace already abandoned: ${name}`);
      }
      db.prepare("UPDATE workspaces SET status = 'abandoned' WHERE id = ?").run(row.id);
      const updated = getWorkspaceByName(db, name);
      if (updated === null) throw new Error("workspace row missing after abandon");
      return updated;
    });
  } finally {
    db.close();
  }
}
