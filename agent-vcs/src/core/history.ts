/**
 * Operation log queries and snapshot diffs (docs/AGENT-VCS.md T1.7).
 *
 * `log` lists operations newest-first with optional path/session/actor
 * filters; `history` is one path oldest-first; `show` renders one
 * operation with the unified diff between its old and new blobs
 * (a delete diffs to empty, a create from empty); `diff` compares two
 * snapshots (numeric id or ref such as `main`) path by path, with
 * insertion/deletion counts for `--stat`. Binary content (NUL in the
 * first 8000 bytes, either side) collapses to one `Binary files ... differ`
 * line and counts as 0/0.
 */
import { getBlob } from "./blobs.js";
import { openStoreDatabase } from "./db.js";
import { notFoundError } from "./errors.js";
import { byteCompare, type ManifestEntry } from "./manifest.js";
import type { OperationRow } from "./record.js";
import { countPatchLines, patchBetween } from "./textdiff.js";
import { entriesForSnapshot, resolveSnapshot } from "./workspaces.js";

export type { OperationRow };

export interface LogFilters {
  path?: string | null;
  sessionId?: string | null;
  actor?: string | null;
  limit?: number | null;
}

/** Newest-first operations across all workspaces, with optional filters. */
export function listOperations(storeDir: string, filters: LogFilters = {}): OperationRow[] {
  const clauses: string[] = [];
  const params: Array<string | number> = [];
  if (filters.path) {
    clauses.push("path = ?");
    params.push(filters.path);
  }
  if (filters.sessionId) {
    clauses.push("session_id = ?");
    params.push(filters.sessionId);
  }
  if (filters.actor) {
    clauses.push("actor = ?");
    params.push(filters.actor);
  }
  const where = clauses.length > 0 ? ` WHERE ${clauses.join(" AND ")}` : "";
  const limit =
    filters.limit !== null && filters.limit !== undefined
      ? ` LIMIT ${Math.trunc(filters.limit)}`
      : "";
  const db = openStoreDatabase(storeDir);
  try {
    return db
      .prepare(`SELECT * FROM operations${where} ORDER BY id DESC${limit}`)
      .all(...params) as unknown as OperationRow[];
  } finally {
    db.close();
  }
}

/** All operations on one path, oldest first (`avc history <path>`). */
export function operationsForPath(storeDir: string, path: string): OperationRow[] {
  const db = openStoreDatabase(storeDir);
  try {
    return db
      .prepare("SELECT * FROM operations WHERE path = ? ORDER BY id ASC")
      .all(path) as unknown as OperationRow[];
  } finally {
    db.close();
  }
}

export function getOperation(storeDir: string, id: number): OperationRow {
  const db = openStoreDatabase(storeDir);
  try {
    const row = db.prepare("SELECT * FROM operations WHERE id = ?").get(id) as
      | OperationRow
      | undefined;
    if (row === undefined) {
      throw notFoundError(`operation not found: ${id}`, "operation_not_found");
    }
    return row;
  } finally {
    db.close();
  }
}

function blobBytes(storeDir: string, hash: string | null): Buffer {
  return hash === null ? Buffer.alloc(0) : getBlob(storeDir, hash);
}

export interface ShowResult {
  operation: OperationRow;
  diff: string;
}

/** One operation plus the unified diff old blob -> new blob. */
export function showOperation(storeDir: string, id: number): ShowResult {
  const operation = getOperation(storeDir, id);
  const diff = patchBetween(
    operation.path,
    blobBytes(storeDir, operation.old_hash),
    blobBytes(storeDir, operation.new_hash),
  );
  return { operation, diff };
}

export interface DiffFile {
  path: string;
  kind: "added" | "deleted" | "modified";
  oldMode: string | null;
  newMode: string | null;
  insertions: number;
  deletions: number;
  diff: string;
}

export interface SnapshotDiff {
  from: { snapshotId: number; manifestHash: string };
  to: { snapshotId: number; manifestHash: string };
  files: DiffFile[];
  stat: { filesChanged: number; insertions: number; deletions: number };
}

/** Diff two snapshots (id or ref name; `main` accepted) path by path. */
export function diffSnapshots(storeDir: string, aArg: string, bArg: string): SnapshotDiff {
  const db = openStoreDatabase(storeDir);
  let aEntries: ManifestEntry[];
  let bEntries: ManifestEntry[];
  let fromSnap;
  let toSnap;
  try {
    fromSnap = resolveSnapshot(db, aArg);
    toSnap = resolveSnapshot(db, bArg);
    aEntries = entriesForSnapshot(storeDir, fromSnap);
    bEntries = entriesForSnapshot(storeDir, toSnap);
  } finally {
    db.close();
  }

  const aByPath = new Map(aEntries.map((e) => [e.path, e]));
  const bByPath = new Map(bEntries.map((e) => [e.path, e]));
  const paths = [...new Set([...aByPath.keys(), ...bByPath.keys()])].sort(byteCompare);

  const files: DiffFile[] = [];
  let insertions = 0;
  let deletions = 0;
  for (const path of paths) {
    const oldEntry = aByPath.get(path);
    const newEntry = bByPath.get(path);
    let kind: DiffFile["kind"];
    if (oldEntry === undefined) kind = "added";
    else if (newEntry === undefined) kind = "deleted";
    else if (oldEntry.hash !== newEntry.hash || oldEntry.mode !== newEntry.mode) kind = "modified";
    else continue;

    const diff = patchBetween(
      path,
      blobBytes(storeDir, oldEntry?.hash ?? null),
      blobBytes(storeDir, newEntry?.hash ?? null),
    );
    const counts = countPatchLines(diff);
    insertions += counts.insertions;
    deletions += counts.deletions;
    files.push({
      path,
      kind,
      oldMode: oldEntry?.mode ?? null,
      newMode: newEntry?.mode ?? null,
      insertions: counts.insertions,
      deletions: counts.deletions,
      diff,
    });
  }

  return {
    from: { snapshotId: fromSnap.id, manifestHash: fromSnap.manifest_hash },
    to: { snapshotId: toSnap.id, manifestHash: toSnap.manifest_hash },
    files,
    stat: { filesChanged: files.length, insertions, deletions },
  };
}
