import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { initStore, openStoreDatabase } from "../src/core/db.js";
import { AvcError } from "../src/core/errors.js";
import { operationsForPath } from "../src/core/history.js";
import { createSnapshot, recordChanges } from "../src/core/record.js";
import { restoreWorkspace } from "../src/core/restore.js";
import { readState } from "../src/core/state.js";
import { parsePathLine, whyLine } from "../src/core/why.js";
import { createWorkspace, getWorkspaceByName, importTree, type WorkspaceRow } from "../src/core/workspaces.js";

let base: string;
let store: string;
let wsDir: string;
let baseSnapshotId: number;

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

function recordHello(actor = "agent_d"): number {
  const rec = recordChanges(store, wsDir, wsRow(), ["hello.txt"], { actor });
  return (rec.operations[0] as { id: number }).id;
}

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), "avc-t18-"));
  store = join(base, "store");
  const src = join(base, "src");
  mkdirSync(src, { recursive: true });
  initStore(store);
  writeTo(src, "hello.txt", "l1\nl2\nl3\n");
  writeTo(src, "run.sh", "#!/bin/sh\n");
  importTree(store, src);
  wsDir = join(base, "ws");
  const created = createWorkspace(store, { name: "one", actor: "agent_d", path: wsDir });
  baseSnapshotId = created.snapshotId;
});

afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

/** Three recorded edits to hello.txt: append l4, change l2, change l1. */
function seedThreeOps(): { op1: number; op2: number; op3: number } {
  writeTo(wsDir, "hello.txt", "l1\nl2\nl3\nl4\n");
  const op1 = recordHello();
  writeTo(wsDir, "hello.txt", "l1\nl2-changed\nl3\nl4\n");
  const op2 = recordHello();
  writeTo(wsDir, "hello.txt", "l1-changed\nl2-changed\nl3\nl4\n");
  const op3 = recordHello();
  return { op1, op2, op3 };
}

describe("why (T1.8)", () => {
  it("attributes each of three edited lines to its operation, untouched line to base", () => {
    const { op1, op2, op3 } = seedThreeOps();

    const w1 = whyLine(store, wsDir, wsRow(), "hello.txt:1", { actor: "agent_d" });
    expect(w1.content).toBe("l1-changed");
    expect(w1.operation?.id).toBe(op3);

    const w2 = whyLine(store, wsDir, wsRow(), "hello.txt:2", { actor: "agent_d" });
    expect(w2.content).toBe("l2-changed");
    expect(w2.operation?.id).toBe(op2);

    const w4 = whyLine(store, wsDir, wsRow(), "hello.txt:4", { actor: "agent_d" });
    expect(w4.content).toBe("l4");
    expect(w4.operation?.id).toBe(op1);

    const w3 = whyLine(store, wsDir, wsRow(), "hello.txt:3", { actor: "agent_d" });
    expect(w3.content).toBe("l3");
    expect(w3.operation).toBeNull();
    expect(w3.baseSnapshotId).toBe(baseSnapshotId);
  });

  it("why records the path first, so an unrecorded edit is attributed", () => {
    seedThreeOps();
    const before = operationsForPath(store, "hello.txt").length;
    writeTo(wsDir, "hello.txt", "l1-changed\nl2-changed\nl3\nl4\nl5\n");
    const w5 = whyLine(store, wsDir, wsRow(), "hello.txt:5", { actor: "agent_d" });
    expect(w5.operation).not.toBeNull();
    expect(w5.content).toBe("l5");
    expect(operationsForPath(store, "hello.txt").length).toBe(before + 1);
  });

  it("why out-of-range line is usage exit 1; missing path is exit 2", () => {
    seedThreeOps();
    let caught: unknown = null;
    try {
      whyLine(store, wsDir, wsRow(), "hello.txt:99", { actor: "agent_d" });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(AvcError);
    expect((caught as AvcError).exitCode).toBe(1);

    caught = null;
    try {
      whyLine(store, wsDir, wsRow(), "ghost.txt:1", { actor: "agent_d" });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(AvcError);
    expect((caught as AvcError).exitCode).toBe(2);
    expect((caught as AvcError).code).toBe("path_not_found");
  });

  it("parsePathLine rejects malformed arguments", () => {
    for (const bad of ["nocolon", "x:0", "x:abc", ":3", "x:"]) {
      expect(() => parsePathLine(bad)).toThrow();
    }
    expect(parsePathLine("a/b.txt:12")).toEqual({ path: "a/b.txt", line: 12 });
    expect(parsePathLine("./a.txt:1")).toEqual({ path: "a.txt", line: 1 });
  });
});

describe("restore (T1.8)", () => {
  it("whole-tree restore rewrites tracked files, deletes tracked-absent, keeps untracked", () => {
    // Target snapshot: hello v1.
    writeTo(wsDir, "hello.txt", "v1-l1\nv1-l2\n");
    recordChanges(store, wsDir, wsRow(), ["hello.txt"], { actor: "agent_d" });
    const snap = createSnapshot(store, wsDir, wsRow(), { actor: "agent_d" });
    expect(snap.created).toBe(true);

    // Diverge: hello v2, run.sh deleted, new.txt created (all recorded).
    writeTo(wsDir, "hello.txt", "v2\n");
    rmSync(join(wsDir, "run.sh"));
    writeTo(wsDir, "new.txt", "new\n");
    recordChanges(store, wsDir, wsRow(), [], { actor: "agent_d" });
    // Untracked file that must survive a whole-tree restore.
    writeTo(wsDir, "keep.txt", "untracked\n");

    const result = restoreWorkspace(store, wsDir, wsRow(), String(snap.snapshotId), [], { actor: "agent_d" });
    expect(result.snapshotId).toBe(snap.snapshotId);
    expect(result.restoredPaths.sort()).toEqual(["hello.txt", "new.txt", "run.sh"]);
    expect(readFileSync(join(wsDir, "hello.txt"), "utf8")).toBe("v1-l1\nv1-l2\n");
    expect(readFileSync(join(wsDir, "run.sh"), "utf8")).toBe("#!/bin/sh\n");
    expect(existsSync(join(wsDir, "new.txt"))).toBe(false);
    expect(readFileSync(join(wsDir, "keep.txt"), "utf8")).toBe("untracked\n");

    // Recorded with tool avc-restore.
    expect(result.operations.length).toBeGreaterThan(0);
    expect(result.operations.every((o) => o.tool_name === "avc-restore")).toBe(true);

    // Recorded state now matches the target snapshot's paths, plus
    // keep.txt: restore records first (newly tracking it) but must not
    // delete a file that was untracked when the restore began.
    const state = readState(wsDir);
    expect(Object.keys(state?.files ?? {}).sort()).toEqual(["hello.txt", "keep.txt", "run.sh"]);
  });

  it("path-scoped restore only touches the named path", () => {
    writeTo(wsDir, "hello.txt", "v1\n");
    recordChanges(store, wsDir, wsRow(), ["hello.txt"], { actor: "agent_d" });
    const snap = createSnapshot(store, wsDir, wsRow(), { actor: "agent_d" });

    writeTo(wsDir, "hello.txt", "v2\n");
    writeTo(wsDir, "run.sh", "#!/bin/sh\necho changed\n");
    recordChanges(store, wsDir, wsRow(), [], { actor: "agent_d" });

    const result = restoreWorkspace(store, wsDir, wsRow(), String(snap.snapshotId), ["hello.txt"], {
      actor: "agent_d",
    });
    expect(result.restoredPaths).toEqual(["hello.txt"]);
    expect(readFileSync(join(wsDir, "hello.txt"), "utf8")).toBe("v1\n");
    expect(readFileSync(join(wsDir, "run.sh"), "utf8")).toBe("#!/bin/sh\necho changed\n");
  });

  it("restore of an already-matching tree restores nothing", () => {
    const snap = createSnapshot(store, wsDir, wsRow(), { actor: "agent_d" });
    const result = restoreWorkspace(store, wsDir, wsRow(), String(snap.snapshotId), [], { actor: "agent_d" });
    expect(result.restoredPaths).toEqual([]);
    expect(result.operations).toEqual([]);
  });

  it("restore with an unknown snapshot is not-found exit 2", () => {
    let caught: unknown = null;
    try {
      restoreWorkspace(store, wsDir, wsRow(), "no-such-ref", [], { actor: "agent_d" });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(AvcError);
    expect((caught as AvcError).exitCode).toBe(2);
  });
});
