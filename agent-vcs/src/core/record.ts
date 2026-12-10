/**
 * Recording changes into operations (docs/AGENT-VCS.md T1.6).
 *
 * `record` compares the working tree against `.avc/state` (rebuilt from
 * the database alone whenever the file is missing, malformed, or behind
 * the DB) and appends one operation row per created/modified/deleted
 * file in a single transaction, then rewrites `.avc/state` atomically.
 * Blobs are always written before any row mentions them. Everything
 * runs under `.avc/lock` (exclusive create; retry 50 ms for up to 10 s;
 * a lock older than 60 s is stale and removed). Path-scoped records
 * always hash the named files (Phase 0 amendment); full scans may reuse
 * a hash only on unchanged size+mtime (scanTree's `previous`).
 *
 * `snapshot` is a full record plus, unless the manifest is identical to
 * the latest snapshot's, a new snapshot row. `status` is read-only: a
 * full scan with hash reuse, compared against the loaded state, writing
 * nothing (no blobs, no state file, no rows).
 */
import {
  closeSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readlinkSync,
  statSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { randomBytes } from "node:crypto";
import { join, resolve } from "node:path";
import ignore from "ignore";
import type { Ignore } from "ignore";
import { putBlob } from "./blobs.js";
import { checkpointWorkspaceRemote } from "./avcdClient.js";
import { openStoreDatabase } from "./db.js";
import { conflictError, usageError } from "./errors.js";
import {
  assertValidManifestPath,
  serializeManifest,
  type ManifestEntry,
  type ManifestMode,
} from "./manifest.js";
import { withTx } from "./migrations.js";
import { isSecretBasename, scanTree, type PreviousEntry } from "./scan.js";
import {
  avcDir,
  readState,
  writeState,
  type StateFileEntry,
  type WorkspaceState,
} from "./state.js";
import {
  entriesForSnapshot,
  latestSnapshotForWorkspace,
  nowIso,
  type WorkspaceRow,
} from "./workspaces.js";

export interface OperationRow {
  id: number;
  workspace_id: number;
  actor: string;
  ts: string;
  kind: string;
  path: string;
  mode: string | null;
  old_hash: string | null;
  new_hash: string | null;
  source: string;
  session_id: string | null;
  entry_id: string | null;
  tool_name: string | null;
  tool_call_id: string | null;
}

export interface RecordOptions {
  actor: string;
  sessionId?: string | null;
  entryId?: string | null;
  toolName?: string | null;
  toolCallId?: string | null;
  /** Defaults to 'tool' when a tool name is given, else 'scan'. */
  source?: "tool" | "scan";
  maxFileBytes?: number;
  /** Lock wait budget (ms). Default 10000. */
  lockTimeoutMs?: number;
  /** Lock older than this (ms, by mtime) is stale. Default 60000. */
  staleMs?: number;
  /** avcd unix socket for checkpoint-accelerated no-path records (T2.5). */
  avcdSocket?: string | null;
  avcdToken?: string | null;
}

export interface RecordResult {
  operations: OperationRow[];
  state: WorkspaceState;
  oversize: string[];
}

const HARD_SKIP = new Set([".git", ".avc", "node_modules"]);

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

export interface HeldLock {
  release: () => void;
}

/** Acquire `.avc/lock` (exclusive create). Released lock removes the file. */
export function acquireLock(workspaceDir: string, opts: RecordOptions = { actor: "" }): HeldLock {
  const dir = resolve(workspaceDir);
  mkdirSync(avcDir(dir), { recursive: true });
  const lockPath = join(avcDir(dir), "lock");
  const token = `${process.pid}.${Date.now()}.${randomBytes(6).toString("hex")}`;
  const timeoutMs = opts.lockTimeoutMs ?? 10_000;
  const staleMs = opts.staleMs ?? 60_000;
  const deadline = Date.now() + timeoutMs;
  let fd: number | null = null;
  for (;;) {
    try {
      fd = openSync(lockPath, "wx");
      writeSync(fd, `${token}\n`);
      fsyncSync(fd);
      break;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
      let stale = false;
      try {
        stale = Date.now() - statSync(lockPath).mtimeMs > staleMs;
      } catch {
        continue; // holder released between open and stat; retry at once
      }
      if (stale) {
        try {
          unlinkSync(lockPath);
        } catch {
          /* another waiter took it; loop and retry */
        }
        continue;
      }
      if (Date.now() >= deadline) {
        throw conflictError(
          `timed out after ${timeoutMs} ms waiting for workspace lock ${lockPath}`,
          "lock_timeout",
        );
      }
      sleepSync(50);
    }
  }
  const heldFd = fd;
  return {
    release: () => {
      try {
        closeSync(heldFd);
      } catch {
        /* already closed */
      }
      try {
        if (readFileSync(lockPath, "utf8").trim() === token) unlinkSync(lockPath);
      } catch {
        /* gone already */
      }
    },
  };
}

function withLock<T>(workspaceDir: string, opts: RecordOptions, fn: () => T): T {
  const lock = acquireLock(workspaceDir, opts);
  try {
    return fn();
  } finally {
    lock.release();
  }
}

/** Blob size for a rebuilt state entry (0 when the row is somehow absent). */
function blobSize(storeDir: string, hash: string): number {
  const db = openStoreDatabase(storeDir);
  try {
    const row = db.prepare("SELECT size FROM blobs WHERE hash = ?").get(hash) as
      | { size: number }
      | undefined;
    return row?.size ?? 0;
  } finally {
    db.close();
  }
}

/**
 * Rebuild a workspace state from the database alone: latest snapshot's
 * manifest, then operations after that snapshot replays on top. Sizes
 * come from the blobs table; mtimeMs is 0 (unknown), which safely forces
 * a re-hash on the next full scan instead of trusting reuse.
 */
export function rebuildStateFromDb(
  storeDir: string,
  workspace: WorkspaceRow,
): WorkspaceState {
  const db = openStoreDatabase(storeDir);
  let snapshotId: number;
  let lastOpId: number | null;
  let files: Record<string, StateFileEntry>;
  let replay: OperationRow[];
  try {
    const latest = latestSnapshotForWorkspace(db, workspace.id);
    if (latest === null) {
      throw usageError(`workspace ${JSON.stringify(workspace.name)} has no snapshot to rebuild from`);
    }
    snapshotId = latest.id;
    lastOpId = latest.last_op_id;
    files = {};
    for (const entry of entriesForSnapshot(storeDir, latest)) {
      files[entry.path] = { mode: entry.mode, hash: entry.hash, size: 0, mtimeMs: 0 };
    }
    replay = db
      .prepare(
        "SELECT * FROM operations WHERE workspace_id = ? AND id > ? ORDER BY id ASC",
      )
      .all(workspace.id, latest.last_op_id ?? 0) as unknown as OperationRow[];
  } finally {
    db.close();
  }
  for (const op of replay) {
    if (op.kind === "delete") {
      delete files[op.path];
    } else if (op.new_hash !== null) {
      files[op.path] = {
        mode: (op.mode ?? "644") as ManifestMode,
        hash: op.new_hash,
        size: blobSize(storeDir, op.new_hash),
        mtimeMs: 0,
      };
    }
    lastOpId = op.id;
  }
  // Manifest entries start with size 0; fill from the blobs table too.
  for (const entry of Object.values(files)) {
    if (entry.size === 0) entry.size = blobSize(storeDir, entry.hash);
  }
  return { snapshotId, lastOpId, files };
}

/**
 * Load the state cache, rebuilding from the DB when the file is missing,
 * malformed, or behind the database (snapshot id / last op mismatch).
 */
export function loadState(
  storeDir: string,
  workspaceDir: string,
  workspace: WorkspaceRow,
): WorkspaceState {
  let cached: WorkspaceState | null = null;
  try {
    cached = readState(workspaceDir);
  } catch {
    cached = null; // malformed cache: the DB rebuild below is authoritative
  }
  if (cached !== null) {
    const db = openStoreDatabase(storeDir);
    try {
      const latest = latestSnapshotForWorkspace(db, workspace.id);
      const row = db
        .prepare("SELECT MAX(id) AS max_id FROM operations WHERE workspace_id = ?")
        .get(workspace.id) as { max_id: number | null } | undefined;
      const maxOpId = row?.max_id ?? null;
      if (latest !== null && cached.snapshotId === latest.id && cached.lastOpId === maxOpId) {
        return cached;
      }
    } finally {
      db.close();
    }
  }
  return rebuildStateFromDb(storeDir, workspace);
}

function normalizePath(raw: string): string {
  let p = raw;
  while (p.startsWith("./")) p = p.slice(2);
  if (p.startsWith("/") || p.includes("\\")) {
    throw usageError(`record paths must be workspace-relative: ${JSON.stringify(raw)}`);
  }
  assertValidManifestPath(p);
  return p;
}

interface IgnoreRule {
  base: string;
  ig: Ignore;
}

function ignoreRulesFor(root: string, rel: string): IgnoreRule[] {
  const rules: IgnoreRule[] = [];
  const segments = rel.split("/");
  const dirs: string[] = [""];
  let acc = "";
  for (let i = 0; i < segments.length - 1; i++) {
    acc = acc === "" ? (segments[i] as string) : `${acc}/${segments[i]}`;
    dirs.push(acc);
  }
  for (const dir of dirs) {
    const ig = ignore();
    let has = false;
    for (const filename of [".gitignore", ".avcignore"]) {
      try {
        ig.add(readFileSync(join(root, dir, filename), "utf8"));
        has = true;
      } catch {
        /* no ignore file at this depth */
      }
    }
    if (has) rules.push({ base: dir, ig });
  }
  return rules;
}

function isIgnoredPath(root: string, rel: string): boolean {
  const rules = ignoreRulesFor(root, rel);
  if (rules.length === 0) return false;
  const segments = rel.split("/");
  // The file itself, plus every ancestor directory.
  const candidates: string[] = [rel];
  let acc = "";
  for (let i = 0; i < segments.length - 1; i++) {
    acc = acc === "" ? (segments[i] as string) : `${acc}/${segments[i]}`;
    candidates.push(acc);
  }
  for (const rule of rules) {
    for (const candidate of candidates) {
      const sub =
        rule.base === "" ? candidate : candidate.startsWith(`${rule.base}/`)
          ? candidate.slice(rule.base.length + 1)
          : null;
      if (sub === null || sub === "") continue;
      try {
        if (rule.ig.ignores(sub) || rule.ig.ignores(`${sub}/`)) return true;
      } catch {
        /* patterns the ignore pkg rejects: treat as not ignored */
      }
    }
  }
  return false;
}

interface PendingOp {
  kind: "write" | "delete";
  path: string;
  mode: ManifestMode | null;
  oldHash: string | null;
  newHash: string | null;
}

/** Hash one path for a path-scoped record. Null: oversize (warned). */
function hashPathEntry(
  storeDir: string,
  root: string,
  rel: string,
  maxFileBytes: number,
  oversize: string[],
): StateFileEntry | null {
  const abs = join(root, rel);
  const stat = lstatSync(abs);
  if (stat.isSymbolicLink()) {
    const bytes = Buffer.from(readlinkSync(abs), "utf8");
    if (bytes.byteLength > maxFileBytes) {
      oversize.push(rel);
      console.error(`warning: skipping oversize file ${rel} (${bytes.byteLength} bytes > ${maxFileBytes})`);
      return null;
    }
    return { mode: "link", hash: putBlob(storeDir, bytes), size: bytes.byteLength, mtimeMs: stat.mtimeMs };
  }
  if (!stat.isFile()) return null;
  if (stat.size > maxFileBytes) {
    oversize.push(rel);
    console.error(`warning: skipping oversize file ${rel} (${stat.size} bytes > ${maxFileBytes})`);
    return null;
  }
  const hash = putBlob(storeDir, readFileSync(abs));
  return {
    mode: (stat.mode & 0o111) !== 0 ? "755" : "644",
    hash,
    size: stat.size,
    mtimeMs: stat.mtimeMs,
  };
}

export function recordLocked(
  storeDir: string,
  workspaceDir: string,
  workspace: WorkspaceRow,
  paths: readonly string[],
  opts: RecordOptions,
): RecordResult {
  const root = resolve(workspaceDir);
  const maxFileBytes = opts.maxFileBytes ?? 52_428_800;
  const state = loadState(storeDir, root, workspace);
  const working = new Map<string, StateFileEntry>();
  for (const [path, entry] of Object.entries(state.files)) working.set(path, { ...entry });
  const pending: PendingOp[] = [];
  const oversize: string[] = [];

  if (paths.length > 0) {
    const seen = new Set<string>();
    for (const raw of paths) {
      const rel = normalizePath(raw);
      if (seen.has(rel)) continue;
      seen.add(rel);
      const segments = rel.split("/");
      if (segments.some((s) => HARD_SKIP.has(s))) continue;
      const base = segments[segments.length - 1] as string;
      if (isSecretBasename(base)) continue;
      if (isIgnoredPath(root, rel)) continue;

      let stat;
      try {
        stat = lstatSync(join(root, rel));
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") {
          const prev = working.get(rel);
          if (prev !== undefined) {
            pending.push({ kind: "delete", path: rel, mode: null, oldHash: prev.hash, newHash: null });
            working.delete(rel);
          }
          continue;
        }
        throw err;
      }
      if (stat.isDirectory() && !stat.isSymbolicLink()) continue;
      const entry = hashPathEntry(storeDir, root, rel, maxFileBytes, oversize);
      if (entry === null) continue; // oversize: keep any previous entry untouched
      const prev = working.get(rel);
      working.set(rel, entry);
      if (prev === undefined) {
        pending.push({ kind: "write", path: rel, mode: entry.mode, oldHash: null, newHash: entry.hash });
      } else if (prev.hash !== entry.hash || prev.mode !== entry.mode) {
        pending.push({ kind: "write", path: rel, mode: entry.mode, oldHash: prev.hash, newHash: entry.hash });
      }
    }
  } else {
    const previous = new Map<string, PreviousEntry>(
      [...working.entries()].map(([p, e]) => [p, { hash: e.hash, size: e.size, mtimeMs: e.mtimeMs }]),
    );
    const scan = scanTree(root, { storeDir, previous, maxFileBytes });
    const scanned = new Set<string>();
    for (const e of scan.entries) {
      scanned.add(e.path);
      const entry: StateFileEntry = { mode: e.mode, hash: e.hash, size: e.size, mtimeMs: e.mtimeMs };
      const prev = working.get(e.path);
      working.set(e.path, entry);
      if (prev === undefined) {
        pending.push({ kind: "write", path: e.path, mode: e.mode, oldHash: null, newHash: e.hash });
      } else if (prev.hash !== e.hash || prev.mode !== e.mode) {
        pending.push({ kind: "write", path: e.path, mode: e.mode, oldHash: prev.hash, newHash: e.hash });
      }
    }
    oversize.push(...scan.oversize);
    const oversizeSet = new Set(scan.oversize);
    for (const [path, prev] of [...working.entries()]) {
      if (!scanned.has(path) && !oversizeSet.has(path)) {
        pending.push({ kind: "delete", path, mode: null, oldHash: prev.hash, newHash: null });
        working.delete(path);
      }
    }
  }

  const source = opts.source ?? (opts.toolName ? "tool" : "scan");
  const created: OperationRow[] = [];
  if (pending.length > 0) {
    const db = openStoreDatabase(storeDir);
    try {
      withTx(db, () => {
        const stmt = db.prepare(
          "INSERT INTO operations (workspace_id, actor, ts, kind, path, mode, old_hash, new_hash, source, session_id, entry_id, tool_name, tool_call_id) " +
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        );
        for (const op of pending) {
          const ts = nowIso();
          const info = stmt.run(
            workspace.id,
            opts.actor,
            ts,
            op.kind,
            op.path,
            op.mode,
            op.oldHash,
            op.newHash,
            source,
            opts.sessionId ?? null,
            opts.entryId ?? null,
            opts.toolName ?? null,
            opts.toolCallId ?? null,
          );
          created.push({
            id: Number(info.lastInsertRowid),
            workspace_id: workspace.id,
            actor: opts.actor,
            ts,
            kind: op.kind,
            path: op.path,
            mode: op.mode,
            old_hash: op.oldHash,
            new_hash: op.newHash,
            source,
            session_id: opts.sessionId ?? null,
            entry_id: opts.entryId ?? null,
            tool_name: opts.toolName ?? null,
            tool_call_id: opts.toolCallId ?? null,
          });
        }
      });
    } finally {
      db.close();
    }
  }

  const files: Record<string, StateFileEntry> = {};
  for (const [path, entry] of working.entries()) files[path] = entry;
  const newState: WorkspaceState = {
    snapshotId: state.snapshotId,
    lastOpId: created.length > 0 ? (created[created.length - 1] as OperationRow).id : state.lastOpId,
    files,
  };
  writeState(root, newState);
  return { operations: created, state: newState, oversize };
}

/**
 * `avc record [paths...]` (T1.6). Empty paths = full scan; named paths
 * are always hashed individually. Ignored/secret paths are skipped.
 */
export function recordChanges(
  storeDir: string,
  workspaceDir: string,
  workspace: WorkspaceRow,
  paths: readonly string[],
  opts: RecordOptions,
): RecordResult {
  return withLock(workspaceDir, opts, () =>
    recordLocked(storeDir, workspaceDir, workspace, paths, opts),
  );
}

/**
 * Async record (T2.5): with no explicit paths and an avcd socket
 * configured, ask the daemon for a ZFS checkpoint and record only
 * the paths it reports changed. Any daemon failure logs a warning
 * and falls back to a full scan.
 */
export async function recordChangesAsync(
  storeDir: string,
  workspaceDir: string,
  workspace: WorkspaceRow,
  paths: readonly string[],
  opts: RecordOptions,
): Promise<RecordResult> {
  if (paths.length > 0 || !opts.avcdSocket) {
    return recordChanges(storeDir, workspaceDir, workspace, paths, opts);
  }
  const held = acquireLock(workspaceDir, opts);
  try {
    try {
      const cp = await checkpointWorkspaceRemote(
        opts.avcdSocket,
        opts.avcdToken ?? null,
        workspace.name,
      );
      if (cp.changedPaths.length === 0) {
        return {
          operations: [],
          state: loadState(storeDir, workspaceDir, workspace),
          oversize: [],
        };
      }
      return recordLocked(storeDir, workspaceDir, workspace, cp.changedPaths, opts);
    } catch (e) {
      console.error(
        `avc: warning: avcd checkpoint failed (${e instanceof Error ? e.message : String(e)}); falling back to full scan`,
      );
      return recordLocked(storeDir, workspaceDir, workspace, [], opts);
    }
  } finally {
    held.release();
  }
}

export interface SnapshotResult {
  snapshotId: number;
  created: boolean;
  manifestHash: string;
  operations: OperationRow[];
}

export interface SnapshotOptions extends RecordOptions {
  label?: string | null;
}

/**
 * `avc snapshot` (T1.6): full record, then a new snapshot unless the
 * resulting manifest equals the latest snapshot's manifest.
 */
export function createSnapshot(
  storeDir: string,
  workspaceDir: string,
  workspace: WorkspaceRow,
  opts: SnapshotOptions,
): SnapshotResult {
  return withLock(workspaceDir, opts, () =>
    snapshotFromRecord(
      storeDir,
      workspaceDir,
      workspace,
      opts,
      recordLocked(storeDir, workspaceDir, workspace, [], opts),
    ),
  );
}

/** Snapshot-insert half of createSnapshot; caller holds the lock and passes a fresh rec. */
function snapshotFromRecord(
  storeDir: string,
  workspaceDir: string,
  workspace: WorkspaceRow,
  opts: SnapshotOptions,
  rec: RecordResult,
): SnapshotResult {
    const entries: ManifestEntry[] = Object.entries(rec.state.files).map(([path, e]) => ({
      mode: e.mode,
      hash: e.hash,
      path,
    }));
    const manifestHash = putBlob(storeDir, Buffer.from(serializeManifest(entries), "utf8"));

    const db = openStoreDatabase(storeDir);
    try {
      const latest = latestSnapshotForWorkspace(db, workspace.id);
      if (latest !== null && latest.manifest_hash === manifestHash) {
        return {
          snapshotId: latest.id,
          created: false,
          manifestHash,
          operations: rec.operations,
        };
      }
      const snapshotId = withTx(db, () => {
        const info = db
          .prepare(
            "INSERT INTO snapshots (workspace_id, manifest_hash, parent_id, last_op_id, label, session_id, entry_id, created_at) " +
              "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
          )
          .run(
            workspace.id,
            manifestHash,
            latest?.id ?? null,
            rec.state.lastOpId,
            opts.label ?? null,
            opts.sessionId ?? null,
            opts.entryId ?? null,
            nowIso(),
          );
        return Number(info.lastInsertRowid);
      });
      writeState(workspaceDir, { ...rec.state, snapshotId });
      return { snapshotId, created: true, manifestHash, operations: rec.operations };
    } finally {
      db.close();
    }
}

/**
 * Async snapshot (T2.5): same checkpoint acceleration as
 * recordChangesAsync, then the usual snapshot insert, all under one
 * lock acquisition.
 */
export async function createSnapshotAsync(
  storeDir: string,
  workspaceDir: string,
  workspace: WorkspaceRow,
  opts: SnapshotOptions,
): Promise<SnapshotResult> {
  if (!opts.avcdSocket) {
    return createSnapshot(storeDir, workspaceDir, workspace, opts);
  }
  const held = acquireLock(workspaceDir, opts);
  try {
    let rec: RecordResult;
    try {
      const cp = await checkpointWorkspaceRemote(
        opts.avcdSocket,
        opts.avcdToken ?? null,
        workspace.name,
      );
      rec =
        cp.changedPaths.length === 0
          ? { operations: [], state: loadState(storeDir, workspaceDir, workspace), oversize: [] }
          : recordLocked(storeDir, workspaceDir, workspace, cp.changedPaths, opts);
    } catch (e) {
      console.error(
        `avc: warning: avcd checkpoint failed (${e instanceof Error ? e.message : String(e)}); falling back to full scan`,
      );
      rec = recordLocked(storeDir, workspaceDir, workspace, [], opts);
    }
    return snapshotFromRecord(storeDir, workspaceDir, workspace, opts, rec);
  } finally {
    held.release();
  }
}

export interface StatusChange {
  path: string;
  kind: "created" | "modified" | "deleted";
  mode: ManifestMode | null;
  oldMode: ManifestMode | null;
  oldHash: string | null;
  newHash: string | null;
}

/** `avc status` (T1.6): read-only diff of tree vs loaded state. */
export function workspaceStatus(
  storeDir: string,
  workspaceDir: string,
  workspace: WorkspaceRow,
  opts: { maxFileBytes?: number } = {},
): StatusChange[] {
  const root = resolve(workspaceDir);
  const state = loadState(storeDir, root, workspace);
  const previous = new Map<string, PreviousEntry>(
    Object.entries(state.files).map(([p, e]) => [p, { hash: e.hash, size: e.size, mtimeMs: e.mtimeMs }]),
  );
  const scan = scanTree(root, {
    previous,
    ...(opts.maxFileBytes !== undefined ? { maxFileBytes: opts.maxFileBytes } : {}),
    onWarning: () => undefined,
  });
  const changes: StatusChange[] = [];
  const scanned = new Set<string>();
  for (const e of scan.entries) {
    scanned.add(e.path);
    const prev = state.files[e.path];
    if (prev === undefined) {
      changes.push({ path: e.path, kind: "created", mode: e.mode, oldMode: null, oldHash: null, newHash: e.hash });
    } else if (prev.hash !== e.hash || prev.mode !== e.mode) {
      changes.push({
        path: e.path,
        kind: "modified",
        mode: e.mode,
        oldMode: prev.mode,
        oldHash: prev.hash,
        newHash: e.hash,
      });
    }
  }
  const oversizeSet = new Set(scan.oversize);
  for (const path of Object.keys(state.files).sort()) {
    if (!scanned.has(path) && !oversizeSet.has(path)) {
      const prev = state.files[path] as StateFileEntry;
      changes.push({ path, kind: "deleted", mode: null, oldMode: prev.mode, oldHash: prev.hash, newHash: null });
    }
  }
  return changes;
}
