import type { DatabaseSync } from "node:sqlite";
import { getBlob } from "./blobs.js";
import { openStoreDatabase } from "./db.js";
import { conflictError, notFoundError } from "./errors.js";
import { withTx } from "./migrations.js";
import {
  createSnapshotAsync,
  type SnapshotOptions,
} from "./record.js";
import { getSnapshotOrThrow, nowIso, type WorkspaceRow } from "./workspaces.js";

export type LandingStatus =
  | "queued"
  | "merging"
  | "testing"
  | "landed"
  | "conflict"
  | "failed";

export interface LandingRow {
  id: number;
  workspace_id: number;
  snapshot_id: number;
  base_snapshot_id: number;
  status: LandingStatus;
  result_snapshot_id: number | null;
  detail: string | null;
  test_log_hash: string | null;
  created_at: string;
  finished_at: string | null;
}

export type SubmitLandingResult =
  | { kind: "nothing-to-land"; snapshotId: number; manifestHash: string }
  | {
      kind: "queued";
      landing: LandingRow;
      snapshotId: number;
      manifestHash: string;
    };

const TERMINAL_STATUSES: readonly LandingStatus[] = [
  "landed",
  "conflict",
  "failed",
];

/**
 * Snapshot the workspace, then queue a landing unless the snapshot is
 * identical to the workspace's base. Refuses (exit 3) when the workspace
 * already has an active landing (queued/merging/testing).
 */
export async function submitLanding(
  storeDir: string,
  workspaceDir: string,
  workspace: WorkspaceRow,
  opts: SnapshotOptions,
): Promise<SubmitLandingResult> {
  const snap = await createSnapshotAsync(storeDir, workspaceDir, workspace, opts);
  const db = openStoreDatabase(storeDir);
  try {
    return withTx(db, () => {
      const active = db
        .prepare(
          `SELECT id FROM landings
           WHERE workspace_id = ? AND status IN ('queued', 'merging', 'testing')
           ORDER BY id DESC LIMIT 1`,
        )
        .get(workspace.id) as { id: number } | undefined;
      if (active) {
        throw conflictError(
          `workspace ${workspace.name} already has an active landing (#${active.id})`,
          "landing_active",
        );
      }
      const baseId = workspace.base_snapshot_id;
      if (baseId !== null) {
        if (snap.snapshotId === baseId) {
          return {
            kind: "nothing-to-land",
            snapshotId: snap.snapshotId,
            manifestHash: snap.manifestHash,
          };
        }
        const baseSnap = getSnapshotOrThrow(db, baseId);
        if (baseSnap.manifest_hash === snap.manifestHash) {
          return {
            kind: "nothing-to-land",
            snapshotId: snap.snapshotId,
            manifestHash: snap.manifestHash,
          };
        }
      }
      const info = db
        .prepare(
          `INSERT INTO landings
             (workspace_id, snapshot_id, base_snapshot_id, status, created_at)
           VALUES (?, ?, ?, 'queued', ?)`,
        )
        .run(workspace.id, snap.snapshotId, baseId, nowIso());
      const landing = getLanding(db, Number(info.lastInsertRowid));
      return {
        kind: "queued",
        landing,
        snapshotId: snap.snapshotId,
        manifestHash: snap.manifestHash,
      };
    });
  } finally {
    db.close();
  }
}

/** A landing by id, or the latest landing overall when `id` is omitted. */
export function getLanding(db: DatabaseSync, id?: number): LandingRow {
  const row =
    id !== undefined
      ? db.prepare("SELECT * FROM landings WHERE id = ?").get(id)
      : db
          .prepare("SELECT * FROM landings ORDER BY id DESC LIMIT 1")
          .get();
  if (!row) {
    throw notFoundError(
      id !== undefined ? `landing ${id} not found` : "no landings yet",
      "landing_not_found",
    );
  }
  return row as unknown as LandingRow;
}

function workspaceNameFor(db: DatabaseSync, workspaceId: number): string | null {
  const row = db
    .prepare("SELECT name FROM workspaces WHERE id = ?")
    .get(workspaceId) as { name: string } | undefined;
  return row?.name ?? null;
}

function testLogText(storeDir: string, landing: LandingRow): string | null {
  if (!landing.test_log_hash) return null;
  return getBlob(storeDir, landing.test_log_hash).toString("utf8");
}

export function formatLandingText(storeDir: string, landing: LandingRow): string {
  const db = openStoreDatabase(storeDir);
  let name: string | null;
  try {
    name = workspaceNameFor(db, landing.workspace_id);
  } finally {
    db.close();
  }
  const lines = [
    `landing #${landing.id}`,
    `workspace: ${name ?? landing.workspace_id}`,
    `snapshot: ${landing.snapshot_id}`,
    `base: ${landing.base_snapshot_id}`,
    `status: ${landing.status}`,
  ];
  if (landing.result_snapshot_id !== null) {
    lines.push(`result: ${landing.result_snapshot_id}`);
  }
  lines.push(`created: ${landing.created_at}`);
  if (landing.finished_at !== null) {
    lines.push(`finished: ${landing.finished_at}`);
  }
  if (landing.detail) {
    lines.push("detail:");
    lines.push(landing.detail);
  }
  const log = testLogText(storeDir, landing);
  if (log !== null) {
    lines.push("test log:");
    lines.push(log.replace(/\n$/, ""));
  }
  return lines.join("\n");
}

export interface LandingJson {
  id: number;
  workspaceId: number;
  workspaceName: string | null;
  snapshotId: number;
  baseSnapshotId: number;
  status: LandingStatus;
  resultSnapshotId: number | null;
  detail: string | null;
  testLogHash: string | null;
  testLog: string | null;
  createdAt: string;
  finishedAt: string | null;
}

export function landingToJson(storeDir: string, landing: LandingRow): LandingJson {
  const db = openStoreDatabase(storeDir);
  let name: string | null;
  try {
    name = workspaceNameFor(db, landing.workspace_id);
  } finally {
    db.close();
  }
  return {
    id: landing.id,
    workspaceId: landing.workspace_id,
    workspaceName: name,
    snapshotId: landing.snapshot_id,
    baseSnapshotId: landing.base_snapshot_id,
    status: landing.status,
    resultSnapshotId: landing.result_snapshot_id,
    detail: landing.detail,
    testLogHash: landing.test_log_hash,
    testLog: testLogText(storeDir, landing),
    createdAt: landing.created_at,
    finishedAt: landing.finished_at,
  };
}

export interface WaitForLandingOpts {
  pollMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

/** Poll (default every 2s) until the landing reaches a terminal status. */
export async function waitForLanding(
  storeDir: string,
  id?: number,
  opts: WaitForLandingOpts = {},
): Promise<LandingRow> {
  const pollMs = opts.pollMs ?? 2000;
  const sleep =
    opts.sleep ??
    ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  for (;;) {
    const db = openStoreDatabase(storeDir);
    let landing: LandingRow;
    try {
      landing = getLanding(db, id);
    } finally {
      db.close();
    }
    if (TERMINAL_STATUSES.includes(landing.status)) return landing;
    await sleep(pollMs);
  }
}
