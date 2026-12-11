/**
 * `avc rebase` (T3.5): record the workspace, three-way merge current
 * main into it (base = the workspace's base snapshot, ours = current
 * workspace state, theirs = current main), write the result into the
 * workspace, move the workspace base to current main, and record the
 * merge result as `avc-rebase` operations. Conflicts are reported to
 * the caller (the CLI prints them and exits 3); the merge result —
 * including conflict markers — stays in the workspace either way.
 */
import { openStoreDatabase } from "./db.js";
import { notFoundError, usageError } from "./errors.js";
import { byteCompare, sortEntries, type ManifestEntry } from "./manifest.js";
import { mergeIntoWorkspace, type MergeConflict } from "./merge.js";
import { withTx } from "./migrations.js";
import {
  acquireLock,
  recordLocked,
  type OperationRow,
  type RecordOptions,
} from "./record.js";
import {
  entriesForSnapshot,
  getRef,
  getSnapshotOrThrow,
  type WorkspaceRow,
} from "./workspaces.js";

export interface RebaseResult {
  conflicts: MergeConflict[];
  operations: OperationRow[];
  baseSnapshotId: number;
  manifest: ManifestEntry[];
}

export function rebaseWorkspace(
  storeDir: string,
  workspaceDir: string,
  workspace: WorkspaceRow,
  opts: RecordOptions,
): RebaseResult {
  const held = acquireLock(workspaceDir, opts);
  try {
    // Record whatever the workspace currently holds.
    const rec = recordLocked(storeDir, workspaceDir, workspace, [], opts);
    const ours: ManifestEntry[] = sortEntries(
      Object.entries(rec.state.files).map(([path, e]) => ({
        path,
        mode: e.mode,
        hash: e.hash,
      })),
    );

    let baseEntries: ManifestEntry[];
    let theirsEntries: ManifestEntry[];
    let mainSnapshotId: number;
    {
      const db = openStoreDatabase(storeDir);
      try {
        const mainRef = getRef(db, "main");
        if (mainRef === null) {
          throw notFoundError("ref main not found; import a tree first", "main_not_found");
        }
        if (workspace.base_snapshot_id === null) {
          throw usageError(`workspace ${workspace.name} has no base snapshot`);
        }
        const baseSnap = getSnapshotOrThrow(db, workspace.base_snapshot_id);
        const mainSnap = getSnapshotOrThrow(db, mainRef.snapshot_id);
        mainSnapshotId = mainSnap.id;
        baseEntries = entriesForSnapshot(storeDir, baseSnap);
        theirsEntries = entriesForSnapshot(storeDir, mainSnap);
      } finally {
        db.close();
      }
    }

    const result = mergeIntoWorkspace(baseEntries, ours, theirsEntries, storeDir, workspaceDir);

    {
      const db = openStoreDatabase(storeDir);
      try {
        withTx(db, () => {
          db.prepare("UPDATE workspaces SET base_snapshot_id = ? WHERE id = ?")
            .run(mainSnapshotId, workspace.id);
        });
      } finally {
        db.close();
      }
    }

    // Record exactly the paths the merge changed relative to ours.
    const oursByPath = new Map(ours.map((e) => [e.path, e]));
    const resultByPath = new Map(result.manifest.map((e) => [e.path, e]));
    const affected: string[] = [];
    for (const [path, entry] of resultByPath) {
      const prev = oursByPath.get(path);
      if (prev === undefined || prev.hash !== entry.hash || prev.mode !== entry.mode) {
        affected.push(path);
      }
    }
    for (const path of oursByPath.keys()) {
      if (!resultByPath.has(path)) affected.push(path);
    }
    affected.sort(byteCompare);

    const rec2 = recordLocked(storeDir, workspaceDir, workspace, affected, {
      ...opts,
      toolName: "avc-rebase",
      source: "tool",
    });

    return {
      conflicts: result.conflicts,
      operations: rec2.operations,
      baseSnapshotId: mainSnapshotId,
      manifest: result.manifest,
    };
  } finally {
    held.release();
  }
}
