import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { initStore, openStoreDatabase } from "../src/core/db.js";
import { AvcError } from "../src/core/errors.js";
import {
  diffSnapshots,
  getOperation,
  listOperations,
  operationsForPath,
  showOperation,
} from "../src/core/history.js";
import { createSnapshot, recordChanges } from "../src/core/record.js";
import { countPatchLines, createTwoFilesPatch, diffLineOps } from "../src/core/textdiff.js";
import { createWorkspace, getWorkspaceByName, importTree, type WorkspaceRow } from "../src/core/workspaces.js";

let base: string;
let store: string;
let wsDir: string;

function writeTo(root: string, rel: string, content: string): string {
  const abs = join(root, rel);
  mkdirSync(join(abs, ".."), { recursive: true });
  writeFileSync(abs, content);
  return abs;
}

function wsRow(): WorkspaceRow {
  const db = openStoreDatabase(store);
  try {
    const row = getWorkspaceByName(db, "one");
    if (row === null) throw new Error("workspace missing in test setup");
    return row;
  } finally {
    db.close();
  }
}

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), "avc-t17-"));
  store = join(base, "store");
  const src = join(base, "src");
  mkdirSync(src, { recursive: true });
  initStore(store);
  writeTo(src, "hello.txt", "hello\n");
  writeTo(src, "run.sh", "#!/bin/sh\n");
  importTree(store, src);
  wsDir = join(base, "ws");
  createWorkspace(store, { name: "one", actor: "agent_d", path: wsDir });
});

afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

/** Seed: edit hello (agent_d, sess-1, edit tool), create new.txt (agent_e), delete run.sh. */
function seedOps(): { editId: number; createId: number; deleteId: number } {
  writeTo(wsDir, "hello.txt", "hello\nworld\n");
  const edit = recordChanges(store, wsDir, wsRow(), ["hello.txt"], {
    actor: "agent_d",
    sessionId: "sess-1",
    entryId: "entry-1",
    toolName: "edit",
    toolCallId: "call-1",
  });
  writeTo(wsDir, "new.txt", "new\n");
  const create = recordChanges(store, wsDir, wsRow(), ["new.txt"], { actor: "agent_e" });
  rmSync(join(wsDir, "run.sh"));
  const del = recordChanges(store, wsDir, wsRow(), ["run.sh"], { actor: "agent_d" });
  return {
    editId: (edit.operations[0] as { id: number }).id,
    createId: (create.operations[0] as { id: number }).id,
    deleteId: (del.operations[0] as { id: number }).id,
  };
}

describe("log / history / show (T1.7)", () => {
  it("log is newest-first and each filter narrows it", () => {
    const { editId, createId, deleteId } = seedOps();

    const all = listOperations(store);
    expect(all.map((o) => o.id)).toEqual([deleteId, createId, editId]);

    expect(listOperations(store, { path: "hello.txt" }).map((o) => o.id)).toEqual([editId]);
    expect(listOperations(store, { sessionId: "sess-1" }).map((o) => o.id)).toEqual([editId]);
    expect(listOperations(store, { actor: "agent_e" }).map((o) => o.id)).toEqual([createId]);
    expect(listOperations(store, { limit: 2 }).map((o) => o.id)).toEqual([deleteId, createId]);
    expect(listOperations(store, { actor: "agent_d", limit: 1 }).map((o) => o.id)).toEqual([deleteId]);
  });

  it("history is oldest-first for one path", () => {
    const { editId } = seedOps();
    writeTo(wsDir, "hello.txt", "again\n");
    const second = recordChanges(store, wsDir, wsRow(), ["hello.txt"], { actor: "agent_d" });
    const hist = operationsForPath(store, "hello.txt");
    expect(hist.map((o) => o.id)).toEqual([editId, (second.operations[0] as { id: number }).id]);
    expect(operationsForPath(store, "no-such-path")).toEqual([]);
  });

  it("show renders a unified diff with a/ b/ labels; delete diffs to empty", () => {
    const { editId, createId, deleteId } = seedOps();

    const edit = showOperation(store, editId);
    expect(edit.operation.path).toBe("hello.txt");
    expect(edit.diff).toContain("--- a/hello.txt");
    expect(edit.diff).toContain("+++ b/hello.txt");
    expect(edit.diff).toContain("+world");
    expect(countPatchLines(edit.diff)).toEqual({ insertions: 1, deletions: 0 });

    const create = showOperation(store, createId);
    expect(countPatchLines(create.diff)).toEqual({ insertions: 1, deletions: 0 });
    expect(create.diff).toContain("+new");

    const del = showOperation(store, deleteId);
    expect(del.operation.kind).toBe("delete");
    expect(del.operation.new_hash).toBeNull();
    expect(countPatchLines(del.diff)).toEqual({ insertions: 0, deletions: 1 });
    expect(del.diff).toContain("-#!/bin/sh");
  });

  it("show of a missing operation is not-found exit 2", () => {
    let caught: unknown = null;
    try {
      getOperation(store, 9999);
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(AvcError);
    expect((caught as AvcError).exitCode).toBe(2);
    expect((caught as AvcError).code).toBe("operation_not_found");
  });

  it("binary content collapses to a Binary-files line and 0/0 counts", () => {
    writeFileSync(join(wsDir, "bin.dat"), Buffer.from([0, 1, 2, 0, 255]));
    const rec = recordChanges(store, wsDir, wsRow(), ["bin.dat"], { actor: "agent_d" });
    const id = (rec.operations[0] as { id: number }).id;
    const shown = showOperation(store, id);
    expect(shown.diff).toBe("Binary files a/bin.dat and b/bin.dat differ\n");
    expect(countPatchLines(shown.diff)).toEqual({ insertions: 0, deletions: 0 });
  });
});

describe("snapshot diff (T1.7)", () => {
  it("diff main <snap> reports added/modified/deleted with stat counts", () => {
    seedOps();
    const snap = createSnapshot(store, wsDir, wsRow(), { actor: "agent_d" });
    expect(snap.created).toBe(true);

    const result = diffSnapshots(store, "main", String(snap.snapshotId));
    expect(result.from.snapshotId).toBeLessThan(snap.snapshotId);
    expect(result.to.snapshotId).toBe(snap.snapshotId);
    const kinds = new Map(result.files.map((f) => [f.path, f.kind]));
    expect(kinds.get("hello.txt")).toBe("modified");
    expect(kinds.get("new.txt")).toBe("added");
    expect(kinds.get("run.sh")).toBe("deleted");
    // hello +world (1 ins), new.txt +new (1 ins), run.sh -1 line (1 del).
    expect(result.stat).toEqual({ filesChanged: 3, insertions: 2, deletions: 1 });
    const hello = result.files.find((f) => f.path === "hello.txt");
    expect(hello?.insertions).toBe(1);
    // Round-trips through JSON exactly (the --json contract).
    expect(JSON.parse(JSON.stringify(result))).toEqual(result);
  });

  it("diff of a snapshot with itself is empty", () => {
    const snap = createSnapshot(store, wsDir, wsRow(), { actor: "agent_d" });
    const result = diffSnapshots(store, String(snap.snapshotId), String(snap.snapshotId));
    expect(result.files).toEqual([]);
    expect(result.stat).toEqual({ filesChanged: 0, insertions: 0, deletions: 0 });
  });

  it("diff with an unknown ref is not-found exit 2", () => {
    let caught: unknown = null;
    try {
      diffSnapshots(store, "main", "no-such-ref");
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(AvcError);
    expect((caught as AvcError).exitCode).toBe(2);
  });
});

describe("textdiff engine", () => {
  it("identical texts patch to empty; a middle change gets context and headers", () => {
    expect(createTwoFilesPatch("a/x", "b/x", "same\n", "same\n")).toBe("");
    const patch = createTwoFilesPatch(
      "a/x.txt",
      "b/x.txt",
      "l1\nl2\nl3\nl4\nl5\nl6\nl7\n",
      "l1\nl2\nchanged\nl4\nl5\nl6\nl7\n",
    );
    expect(patch).toContain("--- a/x.txt\n+++ b/x.txt\n");
    expect(patch).toContain("-l3");
    expect(patch).toContain("+changed");
    expect(patch).toContain(" l2");
    expect(patch).toContain(" l1"); // 3 context lines before the change reach line 3 from line 1... (l1 is 2 above)
    expect(patch).not.toContain("l7"); // 4 lines after the change: outside the 3-line context window
  });

  it("diffLineOps numbers old/new lines for why-walking", () => {
    const ops = diffLineOps("a\nb\nc\n", "a\nx\nc\n");
    const added = ops.find((o) => o.type === "add");
    const removed = ops.find((o) => o.type === "remove");
    expect(added).toMatchObject({ text: "x", newLine: 2 });
    expect(removed).toMatchObject({ text: "b", oldLine: 2 });
    const same = ops.filter((o) => o.type === "same");
    expect(same.map((o) => [o.oldLine, o.newLine])).toEqual([
      [1, 1],
      [3, 3],
    ]);
  });
});
