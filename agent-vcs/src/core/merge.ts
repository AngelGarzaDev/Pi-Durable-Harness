/**
 * Three-way tree merge (docs/AGENT-VCS.md T3.1).
 *
 * `mergeTrees(base, ours, theirs, storeDir)` walks every path present in
 * any of the three manifests and merges content (hash) and mode
 * separately, in this order:
 *
 *   ours equals base    -> take theirs, including "absent"
 *   theirs equals base  -> take ours
 *   ours equals theirs  -> take ours
 *   both changed, both present, text -> `git merge-file -p` on temp
 *     files (empty base file when base is absent); exit 0 takes the
 *     output blob, exit above 0 is a `text` conflict
 *   both changed and either side binary or a symlink -> `binary`
 *   one side deleted, the other changed -> `delete-modify`
 *   both changed mode to different values -> `mode`
 *
 * On any conflict exactly one conflict is reported for the path (the
 * first reason in the order binary/text, then mode; delete-modify is
 * its own case) and the result entry keeps ours — except that a
 * delete-modify keeps the changed (present) side, which is the same
 * rule read in the workspace's favour during rebase. The result
 * manifest is always valid: sorted, no duplicate paths.
 *
 * `mergeIntoWorkspace` is the same merge except text conflicts keep
 * the conflict-marker output (labels `workspace`, `base`, `main`, via
 * `git merge-file -L`) as the result entry, and the result is written
 * into the workspace directory: result entries are materialized and
 * paths that were in ours but not in the result are removed. Untracked
 * files are never touched.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getBlob, putBlob } from "./blobs.js";
import { internalError } from "./errors.js";
import { materialize, removeTrackedPath } from "./materialize.js";
import {
  byteCompare,
  sortEntries,
  type ManifestEntry,
  type ManifestMode,
} from "./manifest.js";
import { isBinaryBytes } from "./textdiff.js";

export type MergeConflictReason = "text" | "binary" | "delete-modify" | "mode";

export interface MergeConflict {
  path: string;
  reason: MergeConflictReason;
}

export interface MergeResult {
  manifest: ManifestEntry[];
  conflicts: MergeConflict[];
}

type EntryOrAbsent = ManifestEntry | undefined;

function entryEquals(a: EntryOrAbsent, b: EntryOrAbsent): boolean {
  if (a === undefined || b === undefined) return a === b;
  return a.mode === b.mode && a.hash === b.hash;
}

interface GitMergeOutcome {
  clean: boolean;
  output: Buffer;
}

/** Run `git merge-file -p` over temp files holding the three blobs. */
function gitMergeFile(
  oursBytes: Buffer,
  baseBytes: Buffer,
  theirsBytes: Buffer,
): GitMergeOutcome {
  const dir = mkdtempSync(join(tmpdir(), "avc-merge-"));
  try {
    const oursPath = join(dir, "ours");
    const basePath = join(dir, "base");
    const theirsPath = join(dir, "theirs");
    writeFileSync(oursPath, oursBytes);
    writeFileSync(basePath, baseBytes);
    writeFileSync(theirsPath, theirsBytes);
    const res = spawnSync(
      "git",
      [
        "merge-file",
        "-p",
        "--diff3",
        "-L",
        "workspace",
        "-L",
        "base",
        "-L",
        "main",
        oursPath,
        basePath,
        theirsPath,
      ],
      { maxBuffer: 128 * 1024 * 1024 },
    );
    if (res.error !== undefined) {
      throw internalError(
        `git merge-file could not run (is git installed? E9): ${res.error.message}`,
      );
    }
    if (res.status === null) {
      throw internalError("git merge-file was terminated by a signal");
    }
    if (res.status === 0) return { clean: true, output: res.stdout as Buffer };
    if (res.status > 0) return { clean: false, output: res.stdout as Buffer };
    throw internalError(
      `git merge-file failed (status ${res.status}): ${res.stderr.toString("utf8").trim()}`,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function mergeInternal(
  base: readonly ManifestEntry[],
  ours: readonly ManifestEntry[],
  theirs: readonly ManifestEntry[],
  storeDir: string,
  keepTextConflicts: boolean,
): MergeResult {
  const baseByPath = new Map(base.map((e) => [e.path, e]));
  const oursByPath = new Map(ours.map((e) => [e.path, e]));
  const theirsByPath = new Map(theirs.map((e) => [e.path, e]));
  const paths = new Set<string>([
    ...baseByPath.keys(),
    ...oursByPath.keys(),
    ...theirsByPath.keys(),
  ]);
  const sortedPaths = [...paths].sort(byteCompare);

  const manifest: ManifestEntry[] = [];
  const conflicts: MergeConflict[] = [];

  for (const path of sortedPaths) {
    const b = baseByPath.get(path);
    const o = oursByPath.get(path);
    const t = theirsByPath.get(path);

    if (entryEquals(o, b)) {
      if (t !== undefined) manifest.push(t);
      continue;
    }
    if (entryEquals(t, b)) {
      if (o !== undefined) manifest.push(o);
      continue;
    }
    if (entryEquals(o, t)) {
      if (o !== undefined) manifest.push(o);
      continue;
    }

    // Both sides changed the path, differently from each other.
    if (o === undefined || t === undefined) {
      conflicts.push({ path, reason: "delete-modify" });
      const kept = o ?? t;
      if (kept !== undefined) manifest.push(kept);
      continue;
    }

    let reason: MergeConflictReason | null = null;

    // --- content (hash) ---
    let hash: string;
    if (b === undefined) {
      // Both added the path.
      if (o.hash === t.hash) {
        hash = o.hash;
      } else if (
        o.mode === "link" ||
        t.mode === "link" ||
        isBinaryBytes(getBlob(storeDir, o.hash)) ||
        isBinaryBytes(getBlob(storeDir, t.hash))
      ) {
        reason = "binary";
        hash = o.hash;
      } else {
        const outcome = gitMergeFile(
          getBlob(storeDir, o.hash),
          Buffer.alloc(0),
          getBlob(storeDir, t.hash),
        );
        if (outcome.clean) {
          hash = putBlob(storeDir, outcome.output);
        } else {
          reason = "text";
          hash = keepTextConflicts ? putBlob(storeDir, outcome.output) : o.hash;
        }
      }
    } else if (o.hash === b.hash) {
      hash = t.hash;
    } else if (t.hash === b.hash) {
      hash = o.hash;
    } else if (o.hash === t.hash) {
      hash = o.hash;
    } else if (
      o.mode === "link" ||
      t.mode === "link" ||
      b.mode === "link" ||
      isBinaryBytes(getBlob(storeDir, o.hash)) ||
      isBinaryBytes(getBlob(storeDir, t.hash)) ||
      isBinaryBytes(getBlob(storeDir, b.hash))
    ) {
      reason = "binary";
      hash = o.hash;
    } else {
      const outcome = gitMergeFile(
        getBlob(storeDir, o.hash),
        getBlob(storeDir, b.hash),
        getBlob(storeDir, t.hash),
      );
      if (outcome.clean) {
        hash = putBlob(storeDir, outcome.output);
      } else {
        reason = "text";
        hash = keepTextConflicts ? putBlob(storeDir, outcome.output) : o.hash;
      }
    }

    // --- mode ---
    let mode: ManifestMode;
    if (b === undefined) {
      if (o.mode === t.mode) {
        mode = o.mode;
      } else {
        reason ??= "mode";
        mode = o.mode;
      }
    } else if (o.mode === b.mode) {
      mode = t.mode;
    } else if (t.mode === b.mode) {
      mode = o.mode;
    } else if (o.mode === t.mode) {
      mode = o.mode;
    } else {
      reason ??= "mode";
      mode = o.mode;
    }

    if (reason !== null) conflicts.push({ path, reason });
    manifest.push({ mode, hash, path });
  }

  return { manifest: sortEntries(manifest), conflicts };
}

/**
 * Pure three-way merge of manifest entry lists. Text conflicts keep
 * ours in the result manifest (the conflict is still reported);
 * only `mergeIntoWorkspace` keeps the marker output.
 */
export function mergeTrees(
  base: readonly ManifestEntry[],
  ours: readonly ManifestEntry[],
  theirs: readonly ManifestEntry[],
  storeDir: string,
): MergeResult {
  return mergeInternal(base, ours, theirs, storeDir, false);
}

/**
 * Three-way merge written into `workspaceDir`: text conflicts keep
 * the marker output (labels `workspace` / `base` / `main`), other
 * results are materialized, and paths present in ours but absent in
 * the result are removed. Conflicts are still reported. Untracked
 * files in the workspace are left alone.
 */
export function mergeIntoWorkspace(
  base: readonly ManifestEntry[],
  ours: readonly ManifestEntry[],
  theirs: readonly ManifestEntry[],
  storeDir: string,
  workspaceDir: string,
): MergeResult {
  const result = mergeInternal(base, ours, theirs, storeDir, true);
  const resultPaths = new Set(result.manifest.map((e) => e.path));
  for (const entry of ours) {
    if (!resultPaths.has(entry.path)) removeTrackedPath(workspaceDir, entry.path);
  }
  materialize(storeDir, result.manifest, workspaceDir);
  return result;
}
