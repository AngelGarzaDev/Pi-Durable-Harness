import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openStoreDatabase } from "../src/core/db.js";
import { AvcError } from "../src/core/errors.js";
import { scanTree } from "../src/core/scan.js";
import { readState } from "../src/core/state.js";
import {
  abandonWorkspace,
  assertValidWorkspaceName,
  createWorkspace,
  entriesForSnapshot,
  getRef,
  getSnapshotOrThrow,
  getWorkspaceByName,
  importTree,
  listWorkspaceRows,
  resolveWorkspace,
} from "../src/core/workspaces.js";
import { initStore } from "../src/core/db.js";

let base: string;
let store: string;
let src: string;

function writeTo(root: string, rel: string, content: string): string {
  const abs = join(root, rel);
  mkdirSync(join(abs, ".."), { recursive: true });
  writeFileSync(abs, content);
  return abs;
}

function fixtureTree(root: string): void {
  writeTo(root, "hello.txt", "hello\n");
  writeTo(root, "src/index.ts", "export const x = 1;\n");
  const script = writeTo(root, "run.sh", "#!/bin/sh\necho hi\n");
  chmodSync(script, 0o755);
  symlinkSync("hello.txt", join(root, "link.txt"));
  writeTo(root, ".avc/state", "must be skipped");
  writeTo(root, ".env", "SECRET=1");
}

function expectAvcError(fn: () => unknown, exitCode: number, code?: string): void {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(AvcError);
    const e = err as AvcError;
    expect(e.exitCode).toBe(exitCode);
    if (code !== undefined) expect(e.code).toBe(code);
    return;
  }
  throw new Error("expected function to throw");
}

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), "avc-t15-"));
  store = join(base, "store");
  src = join(base, "src");
  mkdirSync(src, { recursive: true });
  initStore(store);
});

afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

describe("avc import / ws create (T1.5)", () => {
  it("import makes ref main whose manifest matches a scan of the source", () => {
    fixtureTree(src);
    const result = importTree(store, src);
    expect(result.fileCount).toBe(4);

    const db = openStoreDatabase(store);
    try {
      const ref = getRef(db, "main");
      expect(ref).not.toBeNull();
      const snap = getSnapshotOrThrow(db, ref!.snapshot_id);
      expect(snap.label).toBe("import");
      expect(snap.workspace_id).toBeNull();
      const manifestEntries = entriesForSnapshot(store, snap);
      const scanned = scanTree(src).entries.map((e) => ({ mode: e.mode, hash: e.hash, path: e.path }));
      expect(manifestEntries).toEqual(scanned);
      // .avc/ and secret files never enter main.
      expect(manifestEntries.map((e) => e.path)).not.toContain(".env");
      expect(manifestEntries.some((e) => e.path.startsWith(".avc/"))).toBe(false);
    } finally {
      db.close();
    }
  });

  it("second import without --force is a usage error; with force it replaces main", () => {
    fixtureTree(src);
    importTree(store, src);
    expectAvcError(() => importTree(store, src), 1, "usage");
    const again = importTree(store, src, { force: true });
    expect(again.snapshotId).toBeGreaterThan(1);
  });

  it("ws create into a missing directory materializes an identical tree", () => {
    fixtureTree(src);
    importTree(store, src);
    const wsDir = join(base, "ws-one");
    const result = createWorkspace(store, { name: "one", actor: "agent_d", path: wsDir });

    expect(existsSync(wsDir)).toBe(true);
    const scanned = scanTree(wsDir).entries.map((e) => ({
      mode: e.mode,
      hash: e.hash,
      path: e.path,
    }));
    const expected = scanTree(src).entries.map((e) => ({ mode: e.mode, hash: e.hash, path: e.path }));
    expect(scanned).toEqual(expected);
    expect(readFileSync(join(wsDir, "hello.txt"), "utf8")).toBe("hello\n");
    expect(readlinkSync(join(wsDir, "link.txt"))).toBe("hello.txt");

    // .avc/workspace + state written; scans skip .avc.
    expect(readFileSync(join(wsDir, ".avc", "workspace"), "utf8").trim()).toBe("one");
    const state = readState(wsDir);
    expect(state).not.toBeNull();
    expect(state!.snapshotId).toBe(result.snapshotId);
    expect(state!.lastOpId).toBeNull();
    expect(Object.keys(state!.files).sort()).toEqual(["hello.txt", "link.txt", "run.sh", "src/index.ts"]);
    expect(state!.files["hello.txt"]?.size).toBe(6);
    expect(typeof state!.files["hello.txt"]?.mtimeMs).toBe("number");

    const db = openStoreDatabase(store);
    try {
      const row = getWorkspaceByName(db, "one");
      expect(row?.status).toBe("active");
      expect(row?.base_snapshot_id).toBe(result.baseSnapshotId);
      const snap = getSnapshotOrThrow(db, result.snapshotId);
      expect(snap.parent_id).toBe(result.baseSnapshotId);
      expect(snap.label).toBe("base");
    } finally {
      db.close();
    }
  });

  it("ws create into an existing empty directory works", () => {
    fixtureTree(src);
    importTree(store, src);
    const wsDir = join(base, "empty-ws");
    mkdirSync(wsDir, { recursive: true });
    const result = createWorkspace(store, { name: "empty-one", actor: "agent_d", path: wsDir });
    expect(result.fileCount).toBe(4);
  });

  it("ws create into a non-empty directory is exit 1 and writes nothing", () => {
    fixtureTree(src);
    importTree(store, src);
    const wsDir = join(base, "busy");
    mkdirSync(wsDir, { recursive: true });
    writeTo(wsDir, "already.txt", "here");
    expectAvcError(() => createWorkspace(store, { name: "busy", actor: "agent_d", path: wsDir }), 1, "usage");
    expect(readFileSync(join(wsDir, "already.txt"), "utf8")).toBe("here");
  });

  it("ws create onto a plain file path is exit 1", () => {
    fixtureTree(src);
    importTree(store, src);
    const filePath = writeTo(base, "a-file", "x");
    expectAvcError(() => createWorkspace(store, { name: "filews", actor: "agent_d", path: filePath }), 1);
  });

  it("bad workspace names are exit 1; boundary names pass", () => {
    for (const bad of ["", "-lead", "UPPER", "has space", "has/slash", "a".repeat(42), "under_score"]) {
      expectAvcError(() => assertValidWorkspaceName(bad), 1, "usage");
    }
    for (const good of ["a", "ws-1", "a".repeat(41)]) {
      assertValidWorkspaceName(good);
    }
    fixtureTree(src);
    importTree(store, src);
    expectAvcError(
      () => createWorkspace(store, { name: "Bad_Name", actor: "a", path: join(base, "w") }),
      1,
    );
  });

  it("duplicate workspace name is exit 1", () => {
    fixtureTree(src);
    importTree(store, src);
    createWorkspace(store, { name: "dup", actor: "agent_d", path: join(base, "w1") });
    expectAvcError(
      () => createWorkspace(store, { name: "dup", actor: "agent_d", path: join(base, "w2") }),
      1,
    );
  });

  it("ws create before import is not-found exit 2 (main_not_found)", () => {
    expectAvcError(
      () => createWorkspace(store, { name: "early", actor: "agent_d", path: join(base, "w") }),
      2,
      "main_not_found",
    );
  });

  it("ws list / abandon / resolve by name and by walking up from a subdir", () => {
    fixtureTree(src);
    importTree(store, src);
    const wsDir = join(base, "listed");
    createWorkspace(store, { name: "listed", actor: "agent_d", path: wsDir });

    const db = openStoreDatabase(store);
    try {
      expect(listWorkspaceRows(db).map((r) => r.name)).toEqual(["listed"]);
    } finally {
      db.close();
    }

    const byName = resolveWorkspace(store, { wsName: "listed" });
    expect(byName.path).toBe(wsDir);
    const nested = join(wsDir, "src");
    const byWalk = resolveWorkspace(store, { cwd: nested });
    expect(byWalk.name).toBe("listed");
    expect(byWalk.path).toBe(wsDir);

    expectAvcError(() => resolveWorkspace(store, { wsName: "nope" }), 2, "workspace_not_found");

    const abandoned = abandonWorkspace(store, "listed");
    expect(abandoned.status).toBe("abandoned");
    expectAvcError(() => abandonWorkspace(store, "listed"), 1);
    expectAvcError(() => abandonWorkspace(store, "ghost"), 2, "workspace_not_found");
  });

  it("import of a missing directory is not-found exit 2", () => {
    expectAvcError(() => importTree(store, join(base, "does-not-exist")), 2, "dir_not_found");
  });
});
