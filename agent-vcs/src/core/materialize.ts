/**
 * Writing manifest entries back to a working tree
 * (docs/AGENT-VCS.md T1.5).
 *
 * `materialize` writes every file in a manifest into a directory with its
 * recorded mode, creates parent folders, and recreates symlinks (the blob
 * holds the link target text). It never deletes anything: removing files
 * that are in the target tree's way is the caller's explicit job (restore
 * and rebase compute their own diffs and only ever delete paths avc
 * tracks — see the whole-tree-restore safety amendment).
 *
 * Paths come from strict manifest parsing, so they cannot escape the
 * target directory; the resolve check here is defence in depth for
 * programmatically built entry lists.
 */
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { getBlob } from "./blobs.js";
import { internalError, usageError } from "./errors.js";
import {
  assertValidManifestPath,
  sortEntries,
  type ManifestEntry,
} from "./manifest.js";

function destInside(rootAbs: string, rel: string): string {
  assertValidManifestPath(rel);
  const dest = resolve(rootAbs, rel);
  const prefix = rootAbs.endsWith(sep) ? rootAbs : rootAbs + sep;
  if (dest !== rootAbs && !dest.startsWith(prefix)) {
    throw usageError(`manifest path escapes the target directory: ${JSON.stringify(rel)}`);
  }
  return dest;
}

/** lstat that returns null when missing (existsSync follows links, so it misses broken symlinks). */
function lstatOrNull(dest: string) {
  try {
    return lstatSync(dest);
  } catch {
    return null;
  }
}

/** Remove whatever sits at `dest` (file, symlink or empty-ish tree). */
function clearDest(dest: string, rel: string): void {
  const stat = lstatOrNull(dest);
  if (!stat) return;
  if (stat.isDirectory() && !stat.isSymbolicLink()) {
    throw internalError(`cannot materialize ${JSON.stringify(rel)}: a directory is in the way`);
  }
  unlinkSync(dest);
}

/**
 * Write every entry of `entries` (a parsed manifest) into `dir`, creating
 * the directory and parent folders as needed. Existing files/symlinks at
 * a target path are replaced; unrelated files in `dir` are left alone.
 */
export function materialize(
  storeDir: string,
  entries: readonly ManifestEntry[],
  dir: string,
): void {
  const rootAbs = resolve(dir);
  mkdirSync(rootAbs, { recursive: true });
  for (const entry of sortEntries([...entries])) {
    const dest = destInside(rootAbs, entry.path);
    mkdirSync(dirname(dest), { recursive: true });
    const bytes = getBlob(storeDir, entry.hash);
    clearDest(dest, entry.path);
    if (entry.mode === "link") {
      symlinkSync(bytes.toString("utf8"), dest);
    } else {
      writeFileSync(dest, bytes);
      chmodSync(dest, entry.mode === "755" ? 0o755 : 0o644);
    }
  }
}

/**
 * Remove one tracked path from a working tree (file or symlink). Missing
 * paths are fine. Directories are refused: avc tracks files only, and a
 * directory at a tracked path means the tree and the state disagree.
 */
export function removeTrackedPath(dir: string, rel: string): void {
  const dest = destInside(resolve(dir), rel);
  const stat = lstatOrNull(dest);
  if (!stat) return;
  if (stat.isDirectory() && !stat.isSymbolicLink()) {
    throw internalError(`cannot remove ${JSON.stringify(rel)}: it is a directory`);
  }
  unlinkSync(dest);
}

/** Read back a materialized entry's bytes (symlink target text included). */
export function readMaterialized(dir: string, entry: ManifestEntry): Buffer {
  const dest = destInside(resolve(dir), entry.path);
  if (entry.mode === "link") {
    return Buffer.from(readlinkSync(dest), "utf8");
  }
  return readFileSync(dest);
}
