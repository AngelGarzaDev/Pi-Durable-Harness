import { openStoreDatabase } from "./db.js";
import type { LandingRow } from "./land.js";
import { withTx } from "./migrations.js";
import { notFoundError } from "./errors.js";
import {
  casRef,
  getRef,
  getSnapshotOrThrow,
  insertSnapshot,
  nowIso,
} from "./workspaces.js";

/**
 * T3.4: advance `main` to a landing's merge result.
 *
 * Inserts a workspace-less snapshot (parent = current main, label
 * `land #<id>`), then compare-and-swaps ref `main` from the snapshot main
 * had when the merge was computed. If main moved in the meantime the CAS
 * fails, the insert is rolled back, and the landing goes back to `queued`
 * so the worker merges again. On success the landing and its workspace are
 * marked `landed`; the optional sync/export hooks then run outside the
 * transaction — a hook failure is logged and reported (synced/exported
 * false) so the worker retries it next loop, but never undoes the landing.
 */
export interface AdvanceHooks {
  syncMain?: () => Promise<void> | void;
  exportGit?: () => Promise<void> | void;
}

export interface AdvanceResult {
  landed: boolean;
  snapshotId: number | null;
  synced: boolean;
  exported: boolean;
}

function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export async function advanceMain(
  storeDir: string,
  landing: LandingRow,
  resultManifestHash: string,
  expectedMainSnapshotId: number,
  hooks: AdvanceHooks = {},
): Promise<AdvanceResult> {
  const db = openStoreDatabase(storeDir);
  let newSnapshotId: number | null = null;
  let casFailed = false;
  try {
    withTx(db, () => {
      const ref = getRef(db, "main");
      if (!ref) {
        throw notFoundError("ref main not found; import a tree first", "main_not_found");
      }
      const landingSnap = getSnapshotOrThrow(db, landing.snapshot_id);
      const id = insertSnapshot(db, {
        workspaceId: null,
        manifestHash: resultManifestHash,
        parentId: ref.snapshot_id,
        lastOpId: landingSnap.last_op_id,
        label: `land #${landing.id}`,
        sessionId: landingSnap.session_id,
        entryId: landingSnap.entry_id,
      });
      if (!casRef(db, "main", expectedMainSnapshotId, id)) {
        casFailed = true;
        throw new Error("avc: cas failed");
      }
      const ts = nowIso();
      db.prepare(
        "UPDATE landings SET status = 'landed', result_snapshot_id = ?, finished_at = ? WHERE id = ?",
      ).run(id, ts, landing.id);
      db.prepare("UPDATE workspaces SET status = 'landed' WHERE id = ?").run(
        landing.workspace_id,
      );
      newSnapshotId = id;
    });
  } catch (e) {
    if (!casFailed) throw e;
    withTx(db, () => {
      db.prepare("UPDATE landings SET status = 'queued', finished_at = NULL WHERE id = ?").run(
        landing.id,
      );
    });
    return { landed: false, snapshotId: null, synced: false, exported: false };
  } finally {
    db.close();
  }

  let synced = false;
  let exported = false;
  if (hooks.syncMain) {
    try {
      await hooks.syncMain();
      synced = true;
    } catch (e) {
      console.error(
        `avc: warning: main sync after landing #${landing.id} failed (${errorMessage(e)}); will retry next worker loop`,
      );
    }
  }
  if (hooks.exportGit) {
    try {
      await hooks.exportGit();
      exported = true;
    } catch (e) {
      console.error(
        `avc: warning: git export after landing #${landing.id} failed (${errorMessage(e)}); will retry next worker loop`,
      );
    }
  }
  return { landed: true, snapshotId: newSnapshotId, synced, exported };
}
