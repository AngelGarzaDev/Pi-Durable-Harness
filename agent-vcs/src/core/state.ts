/**
 * Per-workspace state file `<workspace>/.avc/state` (docs/AGENT-VCS.md
 * Data model / T1.5; lock handling is T1.6 in `record.ts`).
 *
 * JSON shape: `{snapshotId, lastOpId, files: {path: {mode, hash, size,
 * mtimeMs}}}`. A workspace's current state is its latest snapshot plus
 * the operations after it; this file caches exactly that so a scan only
 * compares against one file.
 *
 * Safety amendment: losing or corrupting this file must not lose
 * history. `readState` returns null for a missing file and callers that
 * need a state (record, snapshot, restore, …) rebuild it from the
 * database alone via `rebuildStateFromDb` in record.ts / workspaces.ts.
 * A present-but-malformed file is an error, never silently trusted.
 */
import {
  closeSync,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { assertValidHash } from "./blobs.js";
import { usageError } from "./errors.js";
import {
  assertValidManifestPath,
  type ManifestEntry,
  type ManifestMode,
} from "./manifest.js";

export interface StateFileEntry {
  mode: ManifestMode;
  hash: string;
  size: number;
  mtimeMs: number;
}

export interface WorkspaceState {
  snapshotId: number;
  lastOpId: number | null;
  files: Record<string, StateFileEntry>;
}

export function avcDir(workspaceDir: string): string {
  return join(resolve(workspaceDir), ".avc");
}

export function workspaceNameFile(workspaceDir: string): string {
  return join(avcDir(workspaceDir), "workspace");
}

export function stateFile(workspaceDir: string): string {
  return join(avcDir(workspaceDir), "state");
}

/** Write `.avc/workspace` (the workspace name, one line). */
export function writeWorkspaceName(workspaceDir: string, name: string): void {
  const dir = avcDir(workspaceDir);
  mkdirSync(dir, { recursive: true });
  writeFileSync(workspaceNameFile(workspaceDir), `${name}\n`);
}

/** Read `.avc/workspace`; null when there is no such file. */
export function readWorkspaceName(workspaceDir: string): string | null {
  try {
    const text = readFileSync(workspaceNameFile(workspaceDir), "utf8").trim();
    return text === "" ? null : text;
  } catch {
    return null;
  }
}

function validateState(value: unknown, path: string): WorkspaceState {
  const fail = (why: string): never => {
    throw usageError(`invalid state file ${path}: ${why}`);
  };
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    fail("top level must be an object");
  }
  const v = value as Record<string, unknown>;
  if (!Number.isSafeInteger(v.snapshotId) || (v.snapshotId as number) < 1) {
    fail("snapshotId must be a positive integer");
  }
  if (!(v.lastOpId === null || (Number.isSafeInteger(v.lastOpId) && (v.lastOpId as number) >= 1))) {
    fail("lastOpId must be null or a positive integer");
  }
  if (typeof v.files !== "object" || v.files === null || Array.isArray(v.files)) {
    fail("files must be an object");
  }
  const files: Record<string, StateFileEntry> = {};
  for (const [pathKey, raw] of Object.entries(v.files as Record<string, unknown>)) {
    try {
      assertValidManifestPath(pathKey);
    } catch {
      fail(`bad file path ${JSON.stringify(pathKey)}`);
    }
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
      fail(`files[${JSON.stringify(pathKey)}] must be an object`);
    }
    const f = raw as Record<string, unknown>;
    if (f.mode !== "644" && f.mode !== "755" && f.mode !== "link") {
      fail(`files[${JSON.stringify(pathKey)}].mode must be 644, 755 or link`);
    }
    try {
      assertValidHash(f.hash as string);
    } catch {
      fail(`files[${JSON.stringify(pathKey)}].hash is malformed`);
    }
    if (!Number.isSafeInteger(f.size) || (f.size as number) < 0) {
      fail(`files[${JSON.stringify(pathKey)}].size must be a non-negative integer`);
    }
    if (typeof f.mtimeMs !== "number" || !Number.isFinite(f.mtimeMs) || (f.mtimeMs as number) < 0) {
      fail(`files[${JSON.stringify(pathKey)}].mtimeMs must be a non-negative number`);
    }
    files[pathKey] = {
      mode: f.mode as ManifestMode,
      hash: f.hash as string,
      size: f.size as number,
      mtimeMs: f.mtimeMs as number,
    };
  }
  return {
    snapshotId: v.snapshotId as number,
    lastOpId: v.lastOpId as number | null,
    files,
  };
}

/** Read and validate `.avc/state`; null when the file does not exist. */
export function readState(workspaceDir: string): WorkspaceState | null {
  const path = stateFile(workspaceDir);
  if (!existsSync(path)) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
  } catch (err) {
    throw usageError(
      `invalid state file ${path}: not JSON (${err instanceof Error ? err.message : String(err)})`,
    );
  }
  return validateState(parsed, path);
}

/** Write `.avc/state` atomically: temp file in `.avc/`, fsync, rename. */
export function writeState(workspaceDir: string, state: WorkspaceState): void {
  const dir = avcDir(workspaceDir);
  mkdirSync(dir, { recursive: true });
  const tmp = join(dir, `state.tmp.${process.pid}`);
  const fd = openSync(tmp, "w");
  try {
    writeSync(fd, JSON.stringify(state));
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(tmp, stateFile(workspaceDir));
}

/**
 * Build the `files` map for a state file from manifest entries already
 * materialized in `workspaceDir`, filling size/mtimeMs by stat (T1.5
 * card; this avoids hashing freshly written files).
 */
export function stateFilesFromEntries(
  workspaceDir: string,
  entries: readonly ManifestEntry[],
): Record<string, StateFileEntry> {
  const root = resolve(workspaceDir);
  const files: Record<string, StateFileEntry> = {};
  for (const entry of entries) {
    const stat = lstatSync(join(root, entry.path));
    files[entry.path] = {
      mode: entry.mode,
      hash: entry.hash,
      size: stat.size,
      mtimeMs: stat.mtimeMs,
    };
  }
  return files;
}
