/**
 * Workspace scanner (docs/AGENT-VCS.md, Ignore rules / T1.4).
 *
 * Walks a tree without following symlinks and returns one entry per file:
 * `{path, mode, hash, size, mtimeMs}`. Skipped: `.git/`, `.avc/`,
 * `node_modules/` at any depth, `.gitignore`/`.avcignore` matches at every
 * depth, the secret-file denylist, and files larger than maxFileBytes.
 * Oversize skips are never silent: they are returned in `oversize` and
 * reported through `onWarning` (default: stderr), because a manifest that
 * quietly omits a file does not describe the tree.
 *
 * Symlinks are stored as their target text with mode `link`. Blobs are
 * written only when `storeDir` is given. When `previous` is given, a file
 * whose size and mtimeMs are unchanged reuses the previous hash — this
 * shortcut is only sound for full scans (callers doing path-scoped records
 * must always hash; see the Phase 0 safety amendments in docs/PLAN.md).
 */
import { lstatSync, readFileSync, readdirSync, readlinkSync } from "node:fs";
import { join } from "node:path";
import ignore from "ignore";
import type { Ignore } from "ignore";
import { putBlob, sha256Hex } from "./blobs.js";
import { DEFAULT_MAX_FILE_BYTES } from "./config.js";
import { byteCompare, type ManifestEntry } from "./manifest.js";

export interface ScannedEntry extends ManifestEntry {
  size: number;
  mtimeMs: number;
}

export interface PreviousEntry {
  hash: string;
  size: number;
  mtimeMs: number;
}

export interface ScanOptions {
  /** When set, file contents are stored as blobs in this store. */
  storeDir?: string | null;
  /** Previous scan results for hash reuse (full scans only). */
  previous?: ReadonlyMap<string, PreviousEntry>;
  /** Larger files are skipped with a warning. Default 52428800. */
  maxFileBytes?: number;
  /** Called for every skipped oversize/special file. Default: stderr. */
  onWarning?: (message: string) => void;
}

export interface ScanResult {
  entries: ScannedEntry[];
  /** Workspace-relative paths skipped for exceeding maxFileBytes. */
  oversize: string[];
}

const HARD_SKIP_DIRS = new Set([".git", ".avc", "node_modules"]);
const PRIVATE_KEY_RE = /^id_((rsa|dsa|ecdsa|ed25519)(_|$))/;

/**
 * Basename denylist for files that usually hold secrets. The plan's list
 * (.env, .env.*, *.pem, *.key, id_rsa*) widened per the Phase 0 safety
 * amendments (credentials.json, *.token, .npmrc) plus .netrc and the
 * other standard SSH private-key names.
 */
export function isSecretBasename(name: string): boolean {
  return (
    name === ".env" ||
    name.startsWith(".env.") ||
    name === ".npmrc" ||
    name === ".netrc" ||
    name === "credentials.json" ||
    name.endsWith(".pem") ||
    name.endsWith(".key") ||
    name.endsWith(".token") ||
    name.startsWith("id_rsa") ||
    PRIVATE_KEY_RE.test(name)
  );
}

interface IgnoreRule {
  /** Workspace-relative directory the patterns are relative to ("" = root). */
  base: string;
  ig: Ignore;
}

function readIgnoreFile(dirAbs: string, filename: string): string | null {
  try {
    return readFileSync(join(dirAbs, filename), "utf8");
  } catch {
    return null;
  }
}

function isIgnored(relPath: string, rules: readonly IgnoreRule[], isDir: boolean): boolean {
  for (const rule of rules) {
    const rel = rule.base === "" ? relPath : relPath.slice(rule.base.length + 1);
    if (rel === "" || rel === rule.base) continue;
    if (rule.ig.ignores(rel)) return true;
    if (isDir && rule.ig.ignores(`${rel}/`)) return true;
  }
  return false;
}

/** Scan a tree. `root` may be relative; reported paths are root-relative. */
export function scanTree(root: string, opts: ScanOptions = {}): ScanResult {
  const maxFileBytes = opts.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
  const warn =
    opts.onWarning ??
    ((message: string) => {
      console.error(message);
    });
  const entries: ScannedEntry[] = [];
  const oversize: string[] = [];

  const walk = (relDir: string, rules: IgnoreRule[]): void => {
    const absDir = relDir === "" ? root : join(root, relDir);
    const localRules = [...rules];
    const local = ignore();
    let hasLocal = false;
    for (const filename of [".gitignore", ".avcignore"]) {
      const content = readIgnoreFile(absDir, filename);
      if (content !== null) {
        local.add(content);
        hasLocal = true;
      }
    }
    if (hasLocal) localRules.push({ base: relDir, ig: local });

    const dirents = readdirSync(absDir, { withFileTypes: true }).sort((a, b) =>
      byteCompare(a.name, b.name),
    );

    for (const dirent of dirents) {
      const name = dirent.name;
      const rel = relDir === "" ? name : `${relDir}/${name}`;
      const abs = join(root, rel);

      if (dirent.isSymbolicLink()) {
        if (isSecretBasename(name) || isIgnored(rel, localRules, false)) continue;
        const stat = lstatSync(abs);
        const targetBytes = Buffer.from(readlinkSync(abs), "utf8");
        if (targetBytes.byteLength > maxFileBytes) {
          oversize.push(rel);
          warn(`warning: skipping oversize file ${rel} (${targetBytes.byteLength} bytes > ${maxFileBytes})`);
          continue;
        }
        const hash = opts.storeDir ? putBlob(opts.storeDir, targetBytes) : sha256Hex(targetBytes);
        entries.push({ path: rel, mode: "link", hash, size: targetBytes.byteLength, mtimeMs: stat.mtimeMs });
        continue;
      }

      if (dirent.isDirectory()) {
        if (HARD_SKIP_DIRS.has(name)) continue;
        if (isIgnored(rel, localRules, true)) continue;
        walk(rel, localRules);
        continue;
      }

      if (!dirent.isFile()) {
        warn(`warning: skipping special file ${rel}`);
        continue;
      }

      if (isSecretBasename(name) || isIgnored(rel, localRules, false)) continue;

      const stat = lstatSync(abs);
      if (stat.size > maxFileBytes) {
        oversize.push(rel);
        warn(`warning: skipping oversize file ${rel} (${stat.size} bytes > ${maxFileBytes})`);
        continue;
      }

      const previous = opts.previous?.get(rel);
      const reuse =
        previous !== undefined && previous.size === stat.size && previous.mtimeMs === stat.mtimeMs;
      let hash: string;
      if (reuse) {
        hash = previous.hash;
      } else {
        const bytes = readFileSync(abs);
        hash = opts.storeDir ? putBlob(opts.storeDir, bytes) : sha256Hex(bytes);
      }
      const mode = (stat.mode & 0o111) !== 0 ? "755" : "644";
      entries.push({ path: rel, mode, hash, size: stat.size, mtimeMs: stat.mtimeMs });
    }
  };

  walk("", []);
  entries.sort((a, b) => byteCompare(a.path, b.path));
  oversize.sort(byteCompare);
  return { entries, oversize };
}
