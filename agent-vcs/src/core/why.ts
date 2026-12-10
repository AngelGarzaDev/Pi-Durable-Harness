/**
 * `avc why <path>:<line>` (docs/AGENT-VCS.md T1.8).
 *
 * Records the path first (so unrecorded edits are attributed), then
 * walks the path's operations newest-first: a line the newest write
 * added belongs to that operation; a line it merely carried over is
 * shifted to its line number in the operation's old text and the walk
 * continues. If the line survives every operation, it came from the
 * workspace's base snapshot ("from base snapshot <id>"). Binary and
 * symlink contents cannot be line-mapped: the newest write wins.
 */
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { getBlob } from "./blobs.js";
import { openStoreDatabase } from "./db.js";
import { notFoundError, usageError } from "./errors.js";
import { operationsForPath, type OperationRow } from "./history.js";
import { assertValidManifestPath } from "./manifest.js";
import { recordChanges } from "./record.js";
import { diffLineOps, isBinaryBytes } from "./textdiff.js";
import type { WorkspaceRow } from "./workspaces.js";

export interface WhyResult {
  path: string;
  line: number;
  content: string;
  operation: OperationRow | null;
  baseSnapshotId: number | null;
}

export interface WhyOptions {
  actor: string;
  maxFileBytes?: number;
}

/** Parse `<path>:<line>` (last colon wins, so paths may contain colons). */
export function parsePathLine(arg: string): { path: string; line: number } {
  const idx = arg.lastIndexOf(":");
  if (idx <= 0 || idx === arg.length - 1) {
    throw usageError(`invalid <path>:<line> argument ${JSON.stringify(arg)}`);
  }
  const lineText = arg.slice(idx + 1);
  if (!/^\d+$/.test(lineText) || Number(lineText) < 1) {
    throw usageError(`invalid line number in ${JSON.stringify(arg)} (want a positive integer)`);
  }
  let path = arg.slice(0, idx);
  while (path.startsWith("./")) path = path.slice(2);
  assertValidManifestPath(path);
  return { path, line: Number(lineText) };
}

function firstSnapshotId(storeDir: string, workspaceId: number): number | null {
  const db = openStoreDatabase(storeDir);
  try {
    const row = db
      .prepare("SELECT id FROM snapshots WHERE workspace_id = ? ORDER BY id ASC LIMIT 1")
      .get(workspaceId) as { id: number } | undefined;
    return row?.id ?? null;
  } finally {
    db.close();
  }
}

function blobBytes(storeDir: string, hash: string | null): Buffer {
  return hash === null ? Buffer.alloc(0) : getBlob(storeDir, hash);
}

/** Attribute one line of one path to the operation that introduced it. */
export function whyLine(
  storeDir: string,
  workspaceDir: string,
  workspace: WorkspaceRow,
  arg: string,
  opts: WhyOptions,
): WhyResult {
  const { path, line } = parsePathLine(arg);
  recordChanges(storeDir, workspaceDir, workspace, [path], {
    actor: opts.actor,
    ...(opts.maxFileBytes !== undefined ? { maxFileBytes: opts.maxFileBytes } : {}),
  });

  let bytes: Buffer;
  try {
    bytes = readFileSync(join(resolve(workspaceDir), path));
  } catch {
    throw notFoundError(`path not found in workspace: ${path}`, "path_not_found");
  }

  const ops = operationsForPath(storeDir, path); // oldest first
  const baseSnapshotId = (): number | null => firstSnapshotId(storeDir, workspace.id);

  if (isBinaryBytes(bytes)) {
    const newest = ops.length > 0 ? (ops[ops.length - 1] as OperationRow) : null;
    return {
      path,
      line,
      content: "",
      operation: newest,
      baseSnapshotId: newest === null ? baseSnapshotId() : null,
    };
  }

  const text = bytes.toString("utf8");
  const lines = text === "" ? [] : text.split("\n");
  if (text.endsWith("\n")) lines.pop();
  if (line > lines.length) {
    throw usageError(`line ${line} out of range for ${path} (${lines.length} lines)`);
  }
  const content = lines[line - 1] as string;

  let current = line;
  for (const op of [...ops].reverse()) {
    if (op.kind === "delete") break;
    if (op.mode === "link") {
      return { path, line, content, operation: op, baseSnapshotId: null };
    }
    const oldBytes = blobBytes(storeDir, op.old_hash);
    const newBytes = blobBytes(storeDir, op.new_hash);
    if (isBinaryBytes(newBytes)) {
      return { path, line, content, operation: op, baseSnapshotId: null };
    }
    if (isBinaryBytes(oldBytes)) break;
    const found = diffLineOps(oldBytes.toString("utf8"), newBytes.toString("utf8")).find(
      (o) => o.newLine === current,
    );
    if (found === undefined) break;
    if (found.type === "add") {
      return { path, line, content, operation: op, baseSnapshotId: null };
    }
    if (found.type === "same" && found.oldLine !== undefined) {
      current = found.oldLine;
      continue;
    }
    break;
  }
  return { path, line, content, operation: null, baseSnapshotId: baseSnapshotId() };
}
