/**
 * Minimal line-based unified diff (docs/AGENT-VCS.md T1.7/T1.8).
 *
 * The plan named the `diff` package's createTwoFilesPatch/structuredPatch;
 * to avoid a new dependency this implements the same outputs: `@@` hunks
 * with 3 lines of context, `--- a/<path>` / `+++ b/<path>` headers, and
 * per-line old/new numbering (`diffLineOps`) that `why` walks backwards.
 * The LCS core trims the common prefix/suffix first, so typical edits
 * stay cheap; pathological wholly-rewritten large files are O(n*m).
 */

export interface LineOp {
  type: "same" | "add" | "remove";
  text: string;
  /** 1-based line number in the old text, when the op consumes one. */
  oldLine?: number;
  /** 1-based line number in the new text, when the op consumes one. */
  newLine?: number;
}

interface SplitText {
  lines: string[];
  endsWithNewline: boolean;
}

function splitText(text: string): SplitText {
  if (text === "") return { lines: [], endsWithNewline: true };
  const endsWithNewline = text.endsWith("\n");
  const lines = text.split("\n");
  if (endsWithNewline) lines.pop();
  return { lines, endsWithNewline };
}

/** Line operations transforming oldText into newText. */
export function diffLineOps(oldText: string, newText: string): LineOp[] {
  const oldParts = splitText(oldText);
  const newParts = splitText(newText);
  const a = oldParts.lines;
  const b = newParts.lines;

  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let oldEnd = a.length;
  let newEnd = b.length;
  while (oldEnd > start && newEnd > start && a[oldEnd - 1] === b[newEnd - 1]) {
    oldEnd--;
    newEnd--;
  }

  const ops: LineOp[] = [];
  let oldLine = 1;
  let newLine = 1;
  const pushSame = (text: string): void => {
    ops.push({ type: "same", text, oldLine, newLine });
    oldLine++;
    newLine++;
  };
  const pushRemove = (text: string): void => {
    ops.push({ type: "remove", text, oldLine });
    oldLine++;
  };
  const pushAdd = (text: string): void => {
    ops.push({ type: "add", text, newLine });
    newLine++;
  };

  for (let i = 0; i < start; i++) pushSame(a[i] as string);

  const midOld = a.slice(start, oldEnd);
  const midNew = b.slice(start, newEnd);
  const n = midOld.length;
  const m = midNew.length;
  // LCS lengths over suffixes: dp[i][j] = LCS(midOld[i:], midNew[j:]).
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i]![j] =
        midOld[i] === midNew[j]
          ? (dp[i + 1]![j + 1] as number) + 1
          : Math.max(dp[i + 1]![j] as number, dp[i]![j + 1] as number);
    }
  }
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (midOld[i] === midNew[j]) {
      pushSame(midOld[i] as string);
      i++;
      j++;
    } else if ((dp[i + 1]![j] as number) >= (dp[i]![j + 1] as number)) {
      pushRemove(midOld[i] as string);
      i++;
    } else {
      pushAdd(midNew[j] as string);
      j++;
    }
  }
  while (i < n) pushRemove(midOld[i++] as string);
  while (j < m) pushAdd(midNew[j++] as string);

  for (let k = oldEnd; k < a.length; k++) pushSame(a[k] as string);
  return ops;
}

export interface PatchHunk {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: string[];
}

/** Group line ops into hunks with `context` unchanged lines around changes. */
export function structuredHunks(
  ops: readonly LineOp[],
  oldText: string,
  newText: string,
  context = 3,
): PatchHunk[] {
  const oldParts = splitText(oldText);
  const newParts = splitText(newText);
  const changeIdx: number[] = [];
  ops.forEach((op, idx) => {
    if (op.type !== "same") changeIdx.push(idx);
  });
  if (changeIdx.length === 0) return [];

  const groups: Array<[number, number]> = [];
  let groupStart = changeIdx[0] as number;
  let prev = changeIdx[0] as number;
  for (const idx of changeIdx.slice(1)) {
    const sameBetween = idx - prev - 1;
    if (sameBetween > 2 * context) {
      groups.push([groupStart, prev]);
      groupStart = idx;
    }
    prev = idx;
  }
  groups.push([groupStart, prev]);

  const hunks: PatchHunk[] = [];
  for (const [firstChange, lastChange] of groups) {
    const sliceStart = Math.max(0, firstChange - context);
    const sliceEnd = Math.min(ops.length - 1, lastChange + context);
    const slice = ops.slice(sliceStart, sliceEnd + 1);
    let oldBefore = 0;
    let newBefore = 0;
    for (const op of ops.slice(0, sliceStart)) {
      if (op.type !== "add") oldBefore++;
      if (op.type !== "remove") newBefore++;
    }
    const oldLines = slice.filter((o) => o.type !== "add").length;
    const newLines = slice.filter((o) => o.type !== "remove").length;
    const lines: string[] = [];
    for (const op of slice) {
      const prefix = op.type === "same" ? " " : op.type === "remove" ? "-" : "+";
      lines.push(`${prefix}${op.text}`);
      const atOldEof = op.oldLine !== undefined && op.oldLine === oldParts.lines.length;
      const atNewEof = op.newLine !== undefined && op.newLine === newParts.lines.length;
      if (
        (op.type !== "add" && atOldEof && !oldParts.endsWithNewline) ||
        (op.type !== "remove" && atNewEof && !newParts.endsWithNewline)
      ) {
        lines.push("\\ No newline at end of file");
      }
    }
    hunks.push({
      oldStart: oldLines > 0 ? oldBefore + 1 : oldBefore,
      oldLines,
      newStart: newLines > 0 ? newBefore + 1 : newBefore,
      newLines,
      lines,
    });
  }
  return hunks;
}

/** Unified diff of oldText -> newText with `--- oldName` / `+++ newName`. */
export function createTwoFilesPatch(
  oldName: string,
  newName: string,
  oldText: string,
  newText: string,
  context = 3,
): string {
  if (oldText === newText) return "";
  const hunks = structuredHunks(diffLineOps(oldText, newText), oldText, newText, context);
  if (hunks.length === 0) return "";
  const out: string[] = [`--- ${oldName}`, `+++ ${newName}`];
  for (const hunk of hunks) {
    out.push(`@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`);
    out.push(...hunk.lines);
  }
  return `${out.join("\n")}\n`;
}

/** Count +/- body lines of a patch (headers excluded). */
export function countPatchLines(patch: string): { insertions: number; deletions: number } {
  let insertions = 0;
  let deletions = 0;
  for (const line of patch.split("\n")) {
    if (line.startsWith("+") && !line.startsWith("+++")) insertions++;
    else if (line.startsWith("-") && !line.startsWith("---")) deletions++;
  }
  return { insertions, deletions };
}

/** Binary heuristic from the plan: a NUL byte in the first 8000 bytes. */
export function isBinaryBytes(bytes: Uint8Array): boolean {
  return bytes.subarray(0, 8000).includes(0);
}

/**
 * Patch between two blob contents for one path. Binary content (either
 * side) collapses to a `Binary files a/<path> and b/<path> differ` line.
 */
export function patchBetween(
  path: string,
  oldBytes: Uint8Array,
  newBytes: Uint8Array,
): string {
  if (oldBytes.byteLength === 0 && newBytes.byteLength === 0) return "";
  if (isBinaryBytes(oldBytes) || isBinaryBytes(newBytes)) {
    return `Binary files a/${path} and b/${path} differ\n`;
  }
  return createTwoFilesPatch(
    `a/${path}`,
    `b/${path}`,
    Buffer.from(oldBytes).toString("utf8"),
    Buffer.from(newBytes).toString("utf8"),
  );
}
