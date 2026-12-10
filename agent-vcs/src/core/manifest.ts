/**
 * Tree manifests (docs/AGENT-VCS.md, Data model / T1.4).
 *
 * A manifest is a UTF-8 text file stored as a blob:
 *
 *   avc-manifest 1
 *   <mode> <hash> <path>
 *
 * One line per file, sorted by path in plain byte order, lines end with
 * `\n`. Mode is `644`, `755` or `link` (symlink; blob holds the target).
 * Paths are workspace-relative, use `/`, and never start with `/` or
 * contain a `..` segment. Directories are not listed.
 *
 * Parsing is strict (header, modes, hashes, path rules, sortedness,
 * duplicates) so a corrupt or hand-edited manifest fails loudly instead
 * of silently describing a different tree.
 */
import { assertValidHash } from "./blobs.js";
import { usageError } from "./errors.js";

export const MANIFEST_HEADER = "avc-manifest 1";

export type ManifestMode = "644" | "755" | "link";

export interface ManifestEntry {
  mode: ManifestMode;
  hash: string;
  path: string;
}

const MODES: readonly ManifestMode[] = ["644", "755", "link"];
const LINE_RE = /^(644|755|link) ([0-9a-f]{64}) (.+)$/;

/** Plain byte order on UTF-8 encodings (JS string order is UTF-16). */
export function byteCompare(a: string, b: string): number {
  return Buffer.compare(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
}

export function compareEntries(a: ManifestEntry, b: ManifestEntry): number {
  return byteCompare(a.path, b.path);
}

export function assertValidManifestPath(path: string): void {
  const fail = (why: string): never => {
    throw usageError(`invalid manifest path ${JSON.stringify(path)}: ${why}`);
  };
  if (path === "") fail("empty");
  if (path.startsWith("/")) fail("must be relative");
  if (path.includes("\\")) fail("must use / separators");
  if (path.includes("\n") || path.includes("\r")) fail("must not contain newlines");
  for (const segment of path.split("/")) {
    if (segment === "") fail("empty segment");
    if (segment === "." || segment === "..") fail("dot segments are not allowed");
  }
}

function validateEntries(entries: readonly ManifestEntry[]): void {
  const seen = new Set<string>();
  for (const entry of entries) {
    if (!MODES.includes(entry.mode)) {
      throw usageError(`invalid manifest mode ${JSON.stringify(entry.mode)} for ${JSON.stringify(entry.path)}`);
    }
    assertValidHash(entry.hash);
    assertValidManifestPath(entry.path);
    if (seen.has(entry.path)) {
      throw usageError(`duplicate manifest path ${JSON.stringify(entry.path)}`);
    }
    seen.add(entry.path);
  }
}

/** Entries sorted by path in byte order (input not mutated). */
export function sortEntries(entries: readonly ManifestEntry[]): ManifestEntry[] {
  return [...entries].sort(compareEntries);
}

/** Serialize entries to manifest text. Identical trees give identical bytes. */
export function serializeManifest(entries: readonly ManifestEntry[]): string {
  validateEntries(entries);
  const lines = sortEntries(entries).map((e) => `${e.mode} ${e.hash} ${e.path}`);
  return `${MANIFEST_HEADER}\n${lines.join("\n")}${lines.length > 0 ? "\n" : ""}`;
}

/** Parse manifest text strictly; throws a usage error on any malformation. */
export function parseManifest(text: string): ManifestEntry[] {
  const fail = (why: string, lineNo: number): never => {
    throw usageError(`invalid manifest at line ${lineNo}: ${why}`);
  };
  if (text.includes("\r")) fail("carriage returns are not allowed", 1);
  const lines = text.split("\n");
  // A well-formed manifest ends with "\n", leaving a final empty segment.
  if (lines[lines.length - 1] !== "") fail("missing trailing newline", lines.length);
  lines.pop();
  if (lines[0] !== MANIFEST_HEADER) {
    fail(`header must be ${JSON.stringify(MANIFEST_HEADER)}`, 1);
  }
  const entries: ManifestEntry[] = [];
  let previousPath: string | null = null;
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i] as string;
    const lineNo = i + 1;
    if (line === "") fail("blank line", lineNo);
    const match = LINE_RE.exec(line);
    if (match === null) fail(`malformed line ${JSON.stringify(line)}`, lineNo);
    const [, mode, hash, path] = match as unknown as [string, ManifestMode, string, string];
    try {
      assertValidManifestPath(path);
    } catch (err) {
      fail(err instanceof Error ? err.message : String(err), lineNo);
    }
    if (previousPath !== null && byteCompare(path, previousPath) <= 0) {
      fail(
        previousPath === path
          ? `duplicate path ${JSON.stringify(path)}`
          : `paths out of byte order at ${JSON.stringify(path)}`,
        lineNo,
      );
    }
    previousPath = path;
    entries.push({ mode, hash, path });
  }
  return entries;
}

export interface ManifestDiff {
  /** Entries present in b but not a (b's entry). */
  added: ManifestEntry[];
  /** Entries in both whose hash or mode changed (b's entry). */
  modified: ManifestEntry[];
  /** Entries present in a but not b (a's entry). */
  deleted: ManifestEntry[];
}

/** Diff two manifests; a mode change counts as modified. */
export function diffManifests(a: readonly ManifestEntry[], b: readonly ManifestEntry[]): ManifestDiff {
  const aByPath = new Map(a.map((e) => [e.path, e]));
  const bByPath = new Map(b.map((e) => [e.path, e]));
  const added: ManifestEntry[] = [];
  const modified: ManifestEntry[] = [];
  const deleted: ManifestEntry[] = [];
  for (const entry of b) {
    const prev = aByPath.get(entry.path);
    if (prev === undefined) added.push(entry);
    else if (prev.hash !== entry.hash || prev.mode !== entry.mode) modified.push(entry);
  }
  for (const entry of a) {
    if (!bByPath.has(entry.path)) deleted.push(entry);
  }
  return {
    added: sortEntries(added),
    modified: sortEntries(modified),
    deleted: sortEntries(deleted),
  };
}
