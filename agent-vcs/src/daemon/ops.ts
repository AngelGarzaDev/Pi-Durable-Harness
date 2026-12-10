/**
 * avcd operations that need a zfs parent (docs/AGENT-VCS.md T2.2/T2.4/T2.5).
 *
 * Everything here depends on the structural {@link ZfsLike} interface —
 * the subset of the `Zfs` wrapper class it uses — so tests can drive the
 * same code with an in-memory-filesystem fake (`FakeZfs` in tests).
 *
 * Dataset layout under AVC_ZFS_PARENT (e.g. `faststore/avc`):
 *   <parent>            compression=zstd, dedup=off, atime=off
 *   <parent>/store      mounted at AVC_STORE (the avc store DB + blobs)
 *   <parent>/main       mounted at its inherited mountpoint; mirrors ref main
 *   <parent>/ws         holder dataset; workspaces are <parent>/ws/<name>
 *   <parent>/test       holder; test trees are <parent>/test/<n>
 */
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { openStoreDatabase } from "../core/db.js";
import { notFoundError, usageError } from "../core/errors.js";
import type { ManifestEntry } from "../core/manifest.js";
import { materialize, removeTrackedPath } from "../core/materialize.js";
import {
  readState,
  stateFilesFromEntries,
  writeState,
  type StateFileEntry,
} from "../core/state.js";
import {
  entriesForSnapshot,
  getRef,
  getSnapshotOrThrow,
  type SnapshotRow,
} from "../core/workspaces.js";
import type { ZfsDiffEntry } from "./zfs.js";

/** Structural subset of the Zfs wrapper used by these operations. */
export interface ZfsLike {
  create(name: string, props?: Record<string, string>): Promise<void>;
  snapshot(name: string): Promise<void>;
  clone(snap: string, name: string, mountpoint: string): Promise<void>;
  destroy(name: string, opts?: { recursive?: boolean }): Promise<void>;
  listSnapshots(dataset: string): Promise<string[]>;
  exists(name: string): Promise<boolean>;
  mountpoint(name: string): Promise<string>;
  setMountpoint(name: string, mountpoint: string): Promise<void>;
  mount(name: string): Promise<void>;
  diff(fromSnap: string, to: string): Promise<ZfsDiffEntry[]>;
}

export interface AvcdDeps {
  storeDir: string;
  zfs: ZfsLike;
  parent: string;
  wsMountRoot: string;
}

export interface SetupResult {
  parent: string;
  storeDataset: string;
  mainDataset: string;
  wsDataset: string;
  testDataset: string;
}

function trimParent(parent: string): string {
  return parent.replace(/\/+$/, "");
}

/**
 * Create the avc dataset tree (T2.2). Idempotent: existing datasets are
 * left alone. Refuses to run when a Phase 1 store already exists at
 * AVC_STORE but the store dataset does not — setup never moves data;
 * the operator copies the store into the dataset mountpoint by hand.
 */
export async function setupDatasets(deps: AvcdDeps): Promise<SetupResult> {
  const parent = trimParent(deps.parent);
  const storeDataset = `${parent}/store`;
  const mainDataset = `${parent}/main`;
  const wsDataset = `${parent}/ws`;
  const testDataset = `${parent}/test`;
  const { zfs, storeDir } = deps;

  if (existsSync(join(storeDir, "avc.db")) && !(await zfs.exists(storeDataset))) {
    throw usageError(
      `existing avc store found at ${storeDir} but dataset ${storeDataset} does not exist; ` +
        `setup never moves data — copy the store into the store dataset mountpoint first ` +
        `(e.g. cp -a ${storeDir}/. <store-mountpoint>/)`,
    );
  }

  if (!(await zfs.exists(parent))) {
    await zfs.create(parent, { compression: "zstd", dedup: "off", atime: "off" });
  }
  if (!(await zfs.exists(storeDataset))) {
    await zfs.create(storeDataset, { mountpoint: storeDir });
  } else {
    const mp = await zfs.mountpoint(storeDataset);
    if (mp !== storeDir) {
      throw usageError(
        `store dataset ${storeDataset} is mounted at ${mp}, expected ${storeDir}; ` +
          `refusing to move data — copy the store manually`,
      );
    }
  }
  if (!(await zfs.exists(mainDataset))) await zfs.create(mainDataset, {});
  if (!(await zfs.exists(wsDataset))) await zfs.create(wsDataset, {});
  if (!(await zfs.exists(testDataset))) await zfs.create(testDataset, {});

  return { parent, storeDataset, mainDataset, wsDataset, testDataset };
}

export interface SyncMainResult {
  snapshotId: number;
  manifestHash: string;
}

/**
 * Make `<parent>/main` mirror ref `main` (T2.2): write/delete tracked
 * files to match the manifest, refresh `.avc/state`, then snapshot as
 * `main@s<snapshotId>` unless that snapshot already exists.
 */
export async function syncMain(deps: AvcdDeps): Promise<SyncMainResult> {
  const parent = trimParent(deps.parent);
  const { zfs, storeDir } = deps;
  const mainDataset = `${parent}/main`;

  let snapshot: SnapshotRow;
  let entries: ManifestEntry[];
  const db = openStoreDatabase(storeDir);
  try {
    const ref = getRef(db, "main");
    if (ref === null) {
      throw notFoundError(
        "no main snapshot: import a tree first (avc import)",
        "main_not_found",
      );
    }
    snapshot = getSnapshotOrThrow(db, ref.snapshot_id);
    entries = entriesForSnapshot(storeDir, snapshot);
  } finally {
    db.close();
  }

  const mainMount = await zfs.mountpoint(mainDataset);
  mkdirSync(mainMount, { recursive: true });

  let currentFiles: Record<string, StateFileEntry> = {};
  try {
    const state = readState(mainMount);
    if (state !== null) currentFiles = state.files;
  } catch {
    currentFiles = {}; // malformed state: treat the tree as untracked
  }

  const toWrite = entries.filter((entry) => {
    const current = currentFiles[entry.path];
    return current === undefined || current.hash !== entry.hash || current.mode !== entry.mode;
  });
  if (toWrite.length > 0) materialize(storeDir, toWrite, mainMount);

  const wanted = new Set(entries.map((e) => e.path));
  for (const path of Object.keys(currentFiles)) {
    if (!wanted.has(path)) removeTrackedPath(mainMount, path);
  }

  writeState(mainMount, {
    snapshotId: snapshot.id,
    lastOpId: null,
    files: stateFilesFromEntries(mainMount, entries),
  });

  const snapName = `${mainDataset}@s${snapshot.id}`;
  if (!(await zfs.exists(snapName))) await zfs.snapshot(snapName);

  return { snapshotId: snapshot.id, manifestHash: snapshot.manifest_hash };
}
