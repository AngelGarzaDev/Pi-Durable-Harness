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
import { conflictError, notFoundError, usageError } from "../core/errors.js";
import { withTx } from "../core/migrations.js";
import type { ManifestEntry } from "../core/manifest.js";
import { materialize, removeTrackedPath } from "../core/materialize.js";
import {
  readState,
  stateFilesFromEntries,
  writeState,
  writeWorkspaceName,
  type StateFileEntry,
} from "../core/state.js";
import {
  assertValidWorkspaceName,
  entriesForManifestHash,
  entriesForSnapshot,
  getRef,
  getSnapshotOrThrow,
  getWorkspaceByName,
  insertSnapshot,
  listWorkspaceRows,
  nowIso,
  type SnapshotRow,
  type WorkspaceRow,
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
  unmount(name: string): Promise<void>;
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

export interface AvcdWorkspaceInfo {
  name: string;
  path: string;
  actor: string;
  status: string;
  baseSnapshotId: number | null;
  createdAt: string;
  dataset?: string;
}

function workspaceInfo(row: WorkspaceRow, path: string, dataset?: string): AvcdWorkspaceInfo {
  const info: AvcdWorkspaceInfo = {
    name: row.name,
    path,
    actor: row.actor,
    status: row.status,
    baseSnapshotId: row.base_snapshot_id,
    createdAt: row.created_at,
  };
  if (dataset !== undefined) info.dataset = dataset;
  return info;
}

export interface CreateAvcdWorkspaceResult {
  name: string;
  path: string;
  baseSnapshotId: number;
  snapshotId: number;
  fileCount: number;
  dataset: string;
}

/**
 * Create a workspace as a zfs clone of `main@s<id>` (T2.4), mounting
 * it at `<wsMountRoot>/<name>` and writing `.avc/workspace` + a
 * stat-filled `.avc/state` (no hashing). Syncs main first when the
 * `main@s<id>` snapshot is missing.
 */
export async function createAvcdWorkspace(
  deps: AvcdDeps,
  opts: { name: string; actor: string },
): Promise<CreateAvcdWorkspaceResult> {
  assertValidWorkspaceName(opts.name);
  const parent = trimParent(deps.parent);
  const { zfs, storeDir } = deps;

  let snapshot: SnapshotRow;
  let entries: ManifestEntry[];
  const db = openStoreDatabase(storeDir);
  try {
    if (getWorkspaceByName(db, opts.name) !== null) {
      throw usageError(`workspace already exists: ${opts.name}`);
    }
    const ref = getRef(db, "main");
    if (ref === null) {
      throw notFoundError("main does not exist yet (run avc import first)", "main_not_found");
    }
    snapshot = getSnapshotOrThrow(db, ref.snapshot_id);
    entries = entriesForSnapshot(storeDir, snapshot);
  } finally {
    db.close();
  }

  const mainDataset = `${parent}/main`;
  const snapName = `${mainDataset}@s${snapshot.id}`;
  if (!(await zfs.exists(snapName))) await syncMain(deps);

  const dataset = `${parent}/ws/${opts.name}`;
  if (await zfs.exists(dataset)) {
    throw conflictError(`workspace dataset already exists: ${dataset}`, "workspace_exists");
  }
  const mount = join(deps.wsMountRoot, opts.name);
  await zfs.clone(snapName, dataset, mount);
  await zfs.mount(dataset);
  writeWorkspaceName(mount, opts.name);

  let snapshotId: number;
  const db2 = openStoreDatabase(storeDir);
  try {
    snapshotId = withTx(db2, () => {
      const info = db2
        .prepare(
          "INSERT INTO workspaces (name, actor, path, base_snapshot_id, status, created_at) VALUES (?, ?, ?, ?, 'active', ?)",
        )
        .run(opts.name, opts.actor, mount, snapshot.id, nowIso());
      const workspaceId = Number(info.lastInsertRowid);
      return insertSnapshot(db2, {
        workspaceId,
        manifestHash: snapshot.manifest_hash,
        parentId: snapshot.id,
        lastOpId: null,
        label: "base",
      });
    });
  } finally {
    db2.close();
  }

  writeState(mount, {
    snapshotId,
    lastOpId: null,
    files: stateFilesFromEntries(mount, entries),
  });
  await zfs.snapshot(`${dataset}@r0`);

  return {
    name: opts.name,
    path: mount,
    baseSnapshotId: snapshot.id,
    snapshotId,
    fileCount: entries.length,
    dataset,
  };
}

export async function getAvcdWorkspace(
  deps: AvcdDeps,
  name: string,
): Promise<AvcdWorkspaceInfo> {
  const parent = trimParent(deps.parent);
  const db = openStoreDatabase(deps.storeDir);
  let row: WorkspaceRow | null;
  try {
    row = getWorkspaceByName(db, name);
  } finally {
    db.close();
  }
  if (row === null) {
    throw notFoundError(`workspace not found: ${name}`, "workspace_not_found");
  }
  const dataset = `${parent}/ws/${name}`;
  let path = row.path;
  try {
    path = await deps.zfs.mountpoint(dataset);
  } catch {
    // dataset gone (deleted workspace): report the recorded path
  }
  return workspaceInfo(row, path, dataset);
}

export async function listAvcdWorkspaces(deps: AvcdDeps): Promise<AvcdWorkspaceInfo[]> {
  const db = openStoreDatabase(deps.storeDir);
  try {
    return listWorkspaceRows(db).map((row) => workspaceInfo(row, row.path));
  } finally {
    db.close();
  }
}

/**
 * Destroy a workspace dataset (T2.4). Refuses (409) while the
 * workspace is active; after `avc ws abandon` it succeeds. The DB
 * row stays as history.
 */
export async function deleteAvcdWorkspace(
  deps: AvcdDeps,
  name: string,
): Promise<{ name: string; deleted: true }> {
  const parent = trimParent(deps.parent);
  const db = openStoreDatabase(deps.storeDir);
  let row: WorkspaceRow | null;
  try {
    row = getWorkspaceByName(db, name);
  } finally {
    db.close();
  }
  if (row === null) {
    throw notFoundError(`workspace not found: ${name}`, "workspace_not_found");
  }
  if (row.status === "active") {
    throw conflictError(
      `workspace ${name} is active; abandon it first (avc ws abandon ${name})`,
      "workspace_active",
    );
  }
  const dataset = `${parent}/ws/${name}`;
  if (await deps.zfs.exists(dataset)) {
    await deps.zfs.unmount(dataset);
    await deps.zfs.destroy(dataset, { recursive: true });
  }
  return { name, deleted: true };
}

export interface CheckpointInfo {
  name: string;
  snapshot: string;
  changedPaths: string[];
}

/**
 * Checkpoint a workspace dataset (T2.5): diff the live tree against
 * the newest `@r<N>` snapshot, take `@r<N+1>`, and destroy older `@r`
 * snapshots keeping only the newest two. Returns the paths changed
 * since the previous checkpoint (renames contribute both old and new
 * paths) so `avc record` can record exactly those. Avc's own `.avc/`
 * metadata is excluded (the state file changes on every record).
 * With no prior `@r`, takes `@r0` and returns every tracked path.
 */
export async function checkpointWorkspace(
  deps: AvcdDeps,
  name: string,
): Promise<CheckpointInfo> {
  const parent = trimParent(deps.parent);
  const db = openStoreDatabase(deps.storeDir);
  let row: WorkspaceRow | null;
  try {
    row = getWorkspaceByName(db, name);
  } finally {
    db.close();
  }
  if (row === null) {
    throw notFoundError(`workspace not found: ${name}`, "workspace_not_found");
  }
  const dataset = `${parent}/ws/${name}`;
  const { zfs } = deps;
  const snaps = await zfs.listSnapshots(dataset);
  const rNums: number[] = [];
  for (const full of snaps) {
    const at = full.lastIndexOf("@");
    const m = at >= 0 ? /^r(\d+)$/.exec(full.slice(at + 1)) : null;
    if (m !== null) rNums.push(Number(m[1]));
  }
  if (rNums.length === 0) {
    await zfs.snapshot(`${dataset}@r0`);
    let mountpoint = row.path;
    try {
      mountpoint = await zfs.mountpoint(dataset);
    } catch {
      mountpoint = row.path;
    }
    let paths: string[] = [];
    try {
      const st = readState(mountpoint);
      if (st !== null) paths = Object.keys(st.files);
    } catch {
      paths = [];
    }
    return { name, snapshot: "r0", changedPaths: paths };
  }
  const prev = Math.max(...rNums);
  const entries = await zfs.diff(`${dataset}@r${prev}`, dataset);
  const changed = new Set<string>();
  for (const e of entries) {
    for (const p of [e.path, e.newPath]) {
      if (p && p !== ".avc" && !p.startsWith(".avc/")) changed.add(p);
    }
  }
  const next = prev + 1;
  await zfs.snapshot(`${dataset}@r${next}`);
  for (const n of rNums) {
    if (n < next - 1) {
      await zfs.destroy(`${dataset}@r${n}`);
    }
  }
  return { name, snapshot: `r${next}`, changedPaths: [...changed] };
}

export interface TestTreeInfo {
  id: string;
  name: string;
  path: string;
  dataset: string;
}

/**
 * Clone current `main@s<id>` as a test tree at `<parent>/test/<n>`
 * (mounted under `<wsMountRoot>/_test/<n>`) and apply the candidate
 * manifest diffs on top (T2.4).
 */
export async function createTestTree(
  deps: AvcdDeps,
  entries: readonly ManifestEntry[],
): Promise<TestTreeInfo> {
  const parent = trimParent(deps.parent);
  const { zfs, storeDir } = deps;

  let snapshot: SnapshotRow;
  let mainEntries: ManifestEntry[];
  const db = openStoreDatabase(storeDir);
  try {
    const ref = getRef(db, "main");
    if (ref === null) {
      throw notFoundError("main does not exist yet (run avc import first)", "main_not_found");
    }
    snapshot = getSnapshotOrThrow(db, ref.snapshot_id);
    mainEntries = entriesForSnapshot(storeDir, snapshot);
  } finally {
    db.close();
  }

  const snapName = `${parent}/main@s${snapshot.id}`;
  if (!(await zfs.exists(snapName))) await syncMain(deps);

  let n = 1;
  while (await zfs.exists(`${parent}/test/${n}`)) n += 1;
  const dataset = `${parent}/test/${n}`;
  const mount = join(deps.wsMountRoot, "_test", String(n));
  await zfs.clone(snapName, dataset, mount);
  await zfs.mount(dataset);

  const mainByPath = new Map(mainEntries.map((e) => [e.path, e]));
  const toWrite = entries.filter((entry) => {
    const current = mainByPath.get(entry.path);
    return current === undefined || current.hash !== entry.hash || current.mode !== entry.mode;
  });
  if (toWrite.length > 0) materialize(storeDir, toWrite, mount);

  const candidatePaths = new Set(entries.map((e) => e.path));
  for (const entry of mainEntries) {
    if (!candidatePaths.has(entry.path)) removeTrackedPath(mount, entry.path);
  }

  return { id: String(n), name: String(n), path: mount, dataset };
}

/**
 * Like {@link createTestTree} but resolves the candidate entries from a
 * manifest blob by hash, so clients never ship a whole manifest in the
 * request body (avcd bodies are capped at 1MB; found on htpc with a
 * 10k-file workspace whose manifest JSON exceeded the limit).
 */
export async function createTestTreeFromManifest(
  deps: AvcdDeps,
  manifestHash: string,
): Promise<TestTreeInfo> {
  return createTestTree(deps, entriesForManifestHash(deps.storeDir, manifestHash));
}

export async function deleteTestTree(
  deps: AvcdDeps,
  id: string,
): Promise<{ id: string; deleted: true }> {
  if (!/^\d+$/.test(id)) {
    throw usageError(`invalid test tree id: ${JSON.stringify(id)}`);
  }
  const parent = trimParent(deps.parent);
  const dataset = `${parent}/test/${id}`;
  if (!(await deps.zfs.exists(dataset))) {
    throw notFoundError(`test tree not found: ${id}`, "test_tree_not_found");
  }
  await deps.zfs.unmount(dataset);
  await deps.zfs.destroy(dataset, { recursive: true });
  return { id, deleted: true };
}
