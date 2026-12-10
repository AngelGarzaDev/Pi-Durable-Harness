import { spawnSync } from "node:child_process";
import type { SQLInputValue } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { advanceMain, type AdvanceHooks } from "./advance.js";
import {
  createTestTreeRemote,
  deleteTestTreeRemote,
} from "./avcdClient.js";
import { putBlob } from "./blobs.js";
import { openStoreDatabase } from "./db.js";
import { notFoundError } from "./errors.js";
import type { LandingRow } from "./land.js";
import { materialize } from "./materialize.js";
import { serializeManifest } from "./manifest.js";
import { mergeTrees } from "./merge.js";
import { withTx } from "./migrations.js";
import {
  entriesForSnapshot,
  getRef,
  getSnapshotOrThrow,
  nowIso,
} from "./workspaces.js";

/**
 * T3.3: the landing worker.
 *
 * Each iteration: landings stuck in `merging`/`testing` (a previous worker
 * died mid-flight) are reset to `queued`; the oldest queued landing is
 * claimed (`merging`) and three-way merged (base = landing.base_snapshot_id,
 * ours = landing.snapshot_id, theirs = current main). Conflicts land in
 * `conflict` with the conflict list as JSON detail, and no tests run. A
 * clean merge is stored (`testing`) and tested in a test tree — a cloned
 * test tree via avcd when a socket is configured, else a temp-dir
 * materialization — by running AVC_TEST_CMD with `sh -c`. Combined
 * stdout+stderr is stored as the test log blob; nonzero exit or timeout
 * marks the landing `failed`. On pass, advanceMain CASes `main` (a lost
 * CAS requeues the landing for a fresh merge). The test tree is always
 * removed. In loop mode, failed post-landing sync/export hooks are
 * retried at the top of the next iteration; an empty queue polls.
 */
export interface WorkerOptions {
  testCmd: string;
  testTimeoutSec: number;
  avcdSocket?: string | null;
  avcdToken?: string | null;
  hooks?: AdvanceHooks;
  pollMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

export interface WorkerOnceResult {
  processed: boolean;
  landingId: number | null;
  status: string | null;
  synced: boolean;
  exported: boolean;
}

function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function updateLanding(
  storeDir: string,
  id: number,
  sql: string,
  params: SQLInputValue[],
): void {
  const db = openStoreDatabase(storeDir);
  try {
    withTx(db, () => {
      db.prepare(sql).run(...params);
    });
  } finally {
    db.close();
  }
}

function resetStuckLandings(storeDir: string): void {
  updateLanding(
    storeDir,
    -1,
    "UPDATE landings SET status = 'queued' WHERE status IN ('merging', 'testing')",
    [],
  );
}

function claimOldestQueued(storeDir: string): LandingRow | null {
  const db = openStoreDatabase(storeDir);
  try {
    return withTx(db, () => {
      const row = db
        .prepare(
          "SELECT * FROM landings WHERE status = 'queued' ORDER BY id ASC LIMIT 1",
        )
        .get() as LandingRow | undefined;
      if (!row) return null;
      db.prepare(
        "UPDATE landings SET status = 'merging' WHERE id = ? AND status = 'queued'",
      ).run(row.id);
      return { ...row, status: "merging" };
    });
  } finally {
    db.close();
  }
}

interface TestRun {
  failed: boolean;
  logHash: string;
}

function runTestCommand(
  storeDir: string,
  testCmd: string,
  timeoutSec: number,
  cwd: string,
): TestRun {
  const res = spawnSync("sh", ["-c", testCmd], {
    cwd,
    timeout: Math.max(1, timeoutSec) * 1000,
    maxBuffer: 64 * 1024 * 1024,
    encoding: "utf8",
  });
  let output = `${res.stdout ?? ""}${res.stderr ?? ""}`;
  const errCode = (res.error as NodeJS.ErrnoException | undefined)?.code;
  const timedOut = errCode === "ETIMEDOUT";
  if (timedOut) {
    output += `\navc: test command timed out after ${timeoutSec}s\n`;
  } else if (res.error) {
    output += `\navc: test command failed to run: ${res.error.message}\n`;
  }
  const logHash = putBlob(storeDir, Buffer.from(output, "utf8"));
  return { failed: timedOut || res.error !== undefined || res.status !== 0, logHash };
}

export async function runWorkerOnce(
  storeDir: string,
  opts: WorkerOptions,
): Promise<WorkerOnceResult> {
  resetStuckLandings(storeDir);
  const landing = claimOldestQueued(storeDir);
  if (!landing) {
    return { processed: false, landingId: null, status: null, synced: false, exported: false };
  }

  const db = openStoreDatabase(storeDir);
  let mainSnapshotId: number;
  let baseEntries;
  let oursEntries;
  let theirsEntries;
  try {
    const ref = getRef(db, "main");
    if (!ref) {
      throw notFoundError("ref main not found; import a tree first", "main_not_found");
    }
    mainSnapshotId = ref.snapshot_id;
    const baseSnap = getSnapshotOrThrow(db, landing.base_snapshot_id);
    const oursSnap = getSnapshotOrThrow(db, landing.snapshot_id);
    const theirsSnap = getSnapshotOrThrow(db, mainSnapshotId);
    baseEntries = entriesForSnapshot(storeDir, baseSnap);
    oursEntries = entriesForSnapshot(storeDir, oursSnap);
    theirsEntries = entriesForSnapshot(storeDir, theirsSnap);
  } finally {
    db.close();
  }

  const merge = mergeTrees(baseEntries, oursEntries, theirsEntries, storeDir);
  if (merge.conflicts.length > 0) {
    updateLanding(
      storeDir,
      landing.id,
      "UPDATE landings SET status = 'conflict', detail = ?, finished_at = ? WHERE id = ?",
      [JSON.stringify(merge.conflicts), nowIso(), landing.id],
    );
    return {
      processed: true,
      landingId: landing.id,
      status: "conflict",
      synced: false,
      exported: false,
    };
  }

  const resultManifestHash = putBlob(
    storeDir,
    Buffer.from(serializeManifest(merge.manifest)),
  );
  updateLanding(
    storeDir,
    landing.id,
    "UPDATE landings SET status = 'testing' WHERE id = ?",
    [landing.id],
  );

  // Test tree: remote via avcd when a socket is configured, else temp dir.
  let treePath: string;
  let cleanup: () => Promise<void>;
  if (opts.avcdSocket) {
    const tree = await createTestTreeRemote(
      opts.avcdSocket,
      opts.avcdToken ?? null,
      resultManifestHash,
    );
    treePath = tree.path;
    const socket = opts.avcdSocket;
    const token = opts.avcdToken ?? null;
    const id = tree.id;
    cleanup = async () => {
      try {
        await deleteTestTreeRemote(socket, token, id);
      } catch (e) {
        console.error(
          `avc: warning: deleting test tree ${id} failed (${errorMessage(e)})`,
        );
      }
    };
  } else {
    treePath = mkdtempSync(join(tmpdir(), "avc-testtree-"));
    materialize(storeDir, merge.manifest, treePath);
    cleanup = async () => {
      rmSync(treePath, { recursive: true, force: true });
    };
  }

  let run: TestRun;
  try {
    run = runTestCommand(storeDir, opts.testCmd, opts.testTimeoutSec, treePath);
  } finally {
    await cleanup();
  }

  if (run.failed) {
    updateLanding(
      storeDir,
      landing.id,
      "UPDATE landings SET status = 'failed', test_log_hash = ?, finished_at = ? WHERE id = ?",
      [run.logHash, nowIso(), landing.id],
    );
    return {
      processed: true,
      landingId: landing.id,
      status: "failed",
      synced: false,
      exported: false,
    };
  }

  const adv = await advanceMain(
    storeDir,
    { ...landing, status: "testing" },
    resultManifestHash,
    mainSnapshotId,
    opts.hooks ?? {},
  );
  return {
    processed: true,
    landingId: landing.id,
    status: adv.landed ? "landed" : "queued",
    synced: adv.synced,
    exported: adv.exported,
  };
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Loop mode: runWorkerOnce until stopped (Ctrl-C). Sync/export hooks that
 * failed after a landing are retried at the top of the next iteration.
 * Polls every `pollMs` (default 2000) when the queue is empty.
 */
export async function runWorkerLoop(
  storeDir: string,
  opts: WorkerOptions,
): Promise<void> {
  const sleep = opts.sleep ?? defaultSleep;
  const pollMs = opts.pollMs ?? 2000;
  const hooks = opts.hooks ?? {};
  let pendingSync = false;
  let pendingExport = false;
  for (;;) {
    if (pendingSync && hooks.syncMain) {
      try {
        await hooks.syncMain();
        pendingSync = false;
      } catch (e) {
        console.error(
          `avc: warning: retrying main sync failed (${errorMessage(e)}); will retry next loop`,
        );
      }
    }
    if (pendingExport && hooks.exportGit) {
      try {
        await hooks.exportGit();
        pendingExport = false;
      } catch (e) {
        console.error(
          `avc: warning: retrying git export failed (${errorMessage(e)}); will retry next loop`,
        );
      }
    }
    const res = await runWorkerOnce(storeDir, opts);
    if (res.status === "landed") {
      if (hooks.syncMain && !res.synced) pendingSync = true;
      if (hooks.exportGit && !res.exported) pendingExport = true;
    }
    if (!res.processed) await sleep(pollMs);
  }
}
