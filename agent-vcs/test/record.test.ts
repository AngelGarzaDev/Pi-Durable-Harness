import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { sha256Hex } from "../src/core/blobs.js";
import { initStore, openStoreDatabase } from "../src/core/db.js";
import { AvcError } from "../src/core/errors.js";
import { createSnapshot, recordChanges, workspaceStatus } from "../src/core/record.js";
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

function opCount(): number {
  const db = openStoreDatabase(store);
  try {
    const row = db.prepare("SELECT COUNT(*) AS n FROM operations").get() as { n: number };
    return row.n;
  } finally {
    db.close();
  }
}

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), "avc-t16-"));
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

describe("record / snapshot / status (T1.6)", () => {
  it("create + change + delete record as exactly 3 ops; re-record is 0", () => {
    writeTo(wsDir, "new.txt", "new\n");
    writeTo(wsDir, "hello.txt", "hello2\n");
    rmSync(join(wsDir, "run.sh"));

    const result = recordChanges(store, wsDir, wsRow(), [], { actor: "agent_d" });
    expect(result.operations).toHaveLength(3);
    const byPath = new Map(result.operations.map((o) => [o.path, o.kind]));
    expect(byPath.get("new.txt")).toBe("write");
    expect(byPath.get("hello.txt")).toBe("write");
    expect(byPath.get("run.sh")).toBe("delete");
    const helloOp = result.operations.find((o) => o.path === "hello.txt");
    expect(helloOp?.old_hash).toBe(sha256Hex(Buffer.from("hello\n")));
    expect(helloOp?.new_hash).toBe(sha256Hex(Buffer.from("hello2\n")));
    const delOp = result.operations.find((o) => o.path === "run.sh");
    expect(delOp?.new_hash).toBeNull();

    const again = recordChanges(store, wsDir, wsRow(), [], { actor: "agent_d" });
    expect(again.operations).toHaveLength(0);
    expect(opCount()).toBe(3);
  });

  it("chmod +x records one write with mode 755 and the same hash", () => {
    chmodSync(join(wsDir, "hello.txt"), 0o755);
    const result = recordChanges(store, wsDir, wsRow(), ["hello.txt"], { actor: "agent_d" });
    expect(result.operations).toHaveLength(1);
    expect(result.operations[0]?.kind).toBe("write");
    expect(result.operations[0]?.mode).toBe("755");
    expect(result.operations[0]?.new_hash).toBe(result.operations[0]?.old_hash);
  });

  it("path-scoped record only records the named path; status shows the rest", () => {
    writeTo(wsDir, "hello.txt", "changed-a\n");
    writeTo(wsDir, "run.sh", "#!/bin/sh\necho changed\n");
    const result = recordChanges(store, wsDir, wsRow(), ["hello.txt"], { actor: "agent_d" });
    expect(result.operations.map((o) => o.path)).toEqual(["hello.txt"]);

    const changes = workspaceStatus(store, wsDir, wsRow());
    expect(changes).toEqual([
      expect.objectContaining({ path: "run.sh", kind: "modified" }),
    ]);

    const rest = recordChanges(store, wsDir, wsRow(), [], { actor: "agent_d" });
    expect(rest.operations.map((o) => o.path)).toEqual(["run.sh"]);
    expect(workspaceStatus(store, wsDir, wsRow())).toEqual([]);
  });

  it("record of a deleted named path is a delete op; unknown path is a no-op", () => {
    rmSync(join(wsDir, "hello.txt"));
    const result = recordChanges(store, wsDir, wsRow(), ["hello.txt", "never-existed.txt"], {
      actor: "agent_d",
    });
    expect(result.operations).toHaveLength(1);
    expect(result.operations[0]?.kind).toBe("delete");
  });

  it("tool/session/entry/call flags are stored on the operation", () => {
    writeTo(wsDir, "hello.txt", "tool-edit\n");
    recordChanges(store, wsDir, wsRow(), ["hello.txt"], {
      actor: "agent_d",
      sessionId: "sess-1",
      entryId: "entry-9",
      toolName: "edit",
      toolCallId: "call-3",
    });
    const db = openStoreDatabase(store);
    try {
      const row = db
        .prepare("SELECT actor, source, session_id, entry_id, tool_name, tool_call_id FROM operations")
        .get() as Record<string, string>;
      expect(row.actor).toBe("agent_d");
      expect(row.source).toBe("tool");
      expect(row.session_id).toBe("sess-1");
      expect(row.entry_id).toBe("entry-9");
      expect(row.tool_name).toBe("edit");
      expect(row.tool_call_id).toBe("call-3");
    } finally {
      db.close();
    }
  });

  it("secret and ignored paths are skipped silently in path records", () => {
    writeTo(wsDir, ".env", "SECRET=1\n");
    writeTo(wsDir, ".gitignore", "*.log\n");
    writeTo(wsDir, "debug.log", "noisy\n");
    const result = recordChanges(store, wsDir, wsRow(), [".env", "debug.log"], { actor: "agent_d" });
    expect(result.operations).toHaveLength(0);
  });

  it("snapshot: first creates, unchanged repeats the same snapshot, change creates a child", () => {
    writeTo(wsDir, "hello.txt", "snap1\n");
    const first = createSnapshot(store, wsDir, wsRow(), { actor: "agent_d", label: "v1" });
    expect(first.created).toBe(true);

    const second = createSnapshot(store, wsDir, wsRow(), { actor: "agent_d" });
    expect(second.created).toBe(false);
    expect(second.snapshotId).toBe(first.snapshotId);

    writeTo(wsDir, "hello.txt", "snap2\n");
    const third = createSnapshot(store, wsDir, wsRow(), { actor: "agent_d" });
    expect(third.created).toBe(true);
    expect(third.snapshotId).toBeGreaterThan(first.snapshotId);

    const db = openStoreDatabase(store);
    try {
      const thirdRow = db
        .prepare("SELECT parent_id, last_op_id, label FROM snapshots WHERE id = ?")
        .get(third.snapshotId) as { parent_id: number; last_op_id: number; label: string | null };
      expect(thirdRow.parent_id).toBe(first.snapshotId);
      expect(thirdRow.last_op_id).toBeGreaterThan(0);
      const firstRow = db
        .prepare("SELECT label FROM snapshots WHERE id = ?")
        .get(first.snapshotId) as { label: string };
      expect(firstRow.label).toBe("v1");
      const count = db.prepare("SELECT COUNT(*) AS n FROM snapshots WHERE workspace_id IS NOT NULL").get() as { n: number };
      // base snapshot (from ws create) + v1 + third = 3 workspace snapshots.
      expect(count.n).toBe(3);
    } finally {
      db.close();
    }
  });

  it("status writes nothing: no ops, state file untouched", () => {
    writeTo(wsDir, "hello.txt", "unrecorded\n");
    const stateBefore = readFileSync(join(wsDir, ".avc", "state"), "utf8");
    const changes = workspaceStatus(store, wsDir, wsRow());
    expect(changes).toEqual([expect.objectContaining({ path: "hello.txt", kind: "modified" })]);
    expect(opCount()).toBe(0);
    expect(readFileSync(join(wsDir, ".avc", "state"), "utf8")).toBe(stateBefore);
  });

  it("missing .avc/state is rebuilt from the DB with correct old_hash", () => {
    rmSync(join(wsDir, ".avc", "state"));
    writeTo(wsDir, "hello.txt", "after-loss\n");
    const result = recordChanges(store, wsDir, wsRow(), [], { actor: "agent_d" });
    expect(result.operations).toHaveLength(1);
    expect(result.operations[0]?.old_hash).toBe(sha256Hex(Buffer.from("hello\n")));
    expect(existsSync(join(wsDir, ".avc", "state"))).toBe(true);
  });

  it("corrupt .avc/state is rebuilt from the DB, not trusted", () => {
    writeFileSync(join(wsDir, ".avc", "state"), "{not json!");
    writeTo(wsDir, "hello.txt", "after-corrupt\n");
    const result = recordChanges(store, wsDir, wsRow(), ["hello.txt"], { actor: "agent_d" });
    expect(result.operations).toHaveLength(1);
    expect(result.operations[0]?.old_hash).toBe(sha256Hex(Buffer.from("hello\n")));
  });

  it("a stale lock (>60s) is removed and recording proceeds; lock is gone after", () => {
    const lockPath = join(wsDir, ".avc", "lock");
    writeFileSync(lockPath, "99999.old-lock\n");
    const old = new Date(Date.now() - 120_000);
    utimesSync(lockPath, old, old);
    writeTo(wsDir, "hello.txt", "through-stale-lock\n");
    const result = recordChanges(store, wsDir, wsRow(), ["hello.txt"], { actor: "agent_d" });
    expect(result.operations).toHaveLength(1);
    expect(existsSync(lockPath)).toBe(false);
  });

  it("a fresh lock causes a conflict exit 3 after the wait budget", () => {
    writeFileSync(join(wsDir, ".avc", "lock"), "12345.live-lock\n");
    writeTo(wsDir, "hello.txt", "blocked\n");
    let caught: unknown = null;
    try {
      recordChanges(store, wsDir, wsRow(), ["hello.txt"], { actor: "agent_d", lockTimeoutMs: 200 });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(AvcError);
    expect((caught as AvcError).exitCode).toBe(3);
    expect((caught as AvcError).code).toBe("lock_timeout");
    expect(opCount()).toBe(0);
  });
});
