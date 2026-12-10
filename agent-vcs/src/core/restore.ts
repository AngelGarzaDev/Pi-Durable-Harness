/**
 * `avc restore --snapshot <id> [paths...]` (docs/AGENT-VCS.md T1.8).
 *
 * Records the tree first (so the comparison is against recorded state),
 * then writes/deletes exactly the paths whose recorded content differs
 * from the target snapshot, and records those changes with tool
 * `avc-restore`. Safety amendment: only paths avc tracks in the current
 * state are ever deleted — untracked files in the workspace are left
 * alone, even on a whole-tree restore. Everything runs under the
 * workspace lock.
 */
import { acquireLock, loadState, recordLocked, type OperationRow, type RecordOptions } from "./record.js";
import { materialize, removeTrackedPath } from "./materialize.js";
import { openStoreDatabase } from "./db.js";
import { assertValidManifestPath, type ManifestEntry } from "./manifest.js";
import { entriesForSnapshot, resolveSnapshot, type WorkspaceRow } from "./workspaces.js";

export interface RestoreResult {
  snapshotId: number;
  restoredPaths: string[];
  operations: OperationRow[];
  priorOperations: OperationRow[];
}

function normalizePath(raw: string): string {
  let p = raw;
  while (p.startsWith("./")) p = p.slice(2);
  assertValidManifestPath(p);
  return p;
}

export function restoreWorkspace(
  storeDir: string,
  workspaceDir: string,
  workspace: WorkspaceRow,
  snapshotArg: string,
  paths: readonly string[],
  opts: RecordOptions,
): RestoreResult {
  const lock = acquireLock(workspaceDir, opts);
  try {
    // Paths tracked before this restore began. The record-first below may
    // newly track previously untracked files; those are never deleted.
    const trackedBefore = new Set(Object.keys(loadState(storeDir, workspaceDir, workspace).files));
    const prior = recordLocked(storeDir, workspaceDir, workspace, [], opts);
    const current = prior.state.files;

    const db = openStoreDatabase(storeDir);
    let target: ManifestEntry[];
    let snapshotId: number;
    try {
      const snap = resolveSnapshot(db, snapshotArg);
      snapshotId = snap.id;
      target = entriesForSnapshot(storeDir, snap);
    } finally {
      db.close();
    }
    const targetByPath = new Map(target.map((e) => [e.path, e]));

    const toWrite: ManifestEntry[] = [];
    const affected: string[] = [];

    if (paths.length === 0) {
      for (const entry of target) {
        const cur = current[entry.path];
        if (cur === undefined || cur.hash !== entry.hash || cur.mode !== entry.mode) {
          toWrite.push(entry);
          affected.push(entry.path);
        }
      }
      for (const path of Object.keys(current)) {
        if (!targetByPath.has(path) && trackedBefore.has(path)) {
          removeTrackedPath(workspaceDir, path);
          affected.push(path);
        }
      }
    } else {
      const seen = new Set<string>();
      for (const raw of paths) {
        const path = normalizePath(raw);
        if (seen.has(path)) continue;
        seen.add(path);
        const targetEntry = targetByPath.get(path);
        if (targetEntry !== undefined) {
          const cur = current[path];
          if (cur === undefined || cur.hash !== targetEntry.hash || cur.mode !== targetEntry.mode) {
            toWrite.push(targetEntry);
            affected.push(path);
          }
        } else if (trackedBefore.has(path)) {
          removeTrackedPath(workspaceDir, path);
          affected.push(path);
        }
        // Not in target and not tracked: untracked file — never deleted.
      }
    }

    if (toWrite.length > 0) materialize(storeDir, toWrite, workspaceDir);

    let operations: OperationRow[] = [];
    if (affected.length > 0) {
      const rec = recordLocked(storeDir, workspaceDir, workspace, affected, {
        ...opts,
        toolName: "avc-restore",
        source: "tool",
      });
      operations = rec.operations;
    }

    return { snapshotId, restoredPaths: affected, operations, priorOperations: prior.operations };
  } finally {
    lock.release();
  }
}
