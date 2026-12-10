import { afterEach, describe, expect, it } from "vitest";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { sha256Hex } from "../src/core/blobs.js";
import { initStore, openStoreDatabase } from "../src/core/db.js";
import { getLanding, submitLanding } from "../src/core/land.js";
import { rebaseWorkspace } from "../src/core/rebase.js";
import {
  createWorkspace,
  entriesForSnapshot,
  getRef,
  getSnapshotOrThrow,
  getWorkspaceByName,
  importTree,
  type WorkspaceRow,
} from "../src/core/workspaces.js";
import { runWorkerOnce } from "../src/core/worker.js";

const A = "line1\nline2\nline3\n";
const B = "bee\n";

let root: string | null = null;
let store: string;
let wsOneDir: string;
let wsTwoDir: string;

function write(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

function row(name: string): WorkspaceRow {
  const db = openStoreDatabase(store);
  try {
    const r = getWorkspaceByName(db, name);
    if (r === null) throw new Error(`no workspace ${name}`);
    return r;
  } finally {
    db.close();
  }
}

function mainSnapshotId(): number {
  const db = openStoreDatabase(store);
  try {
    const ref = getRef(db, "main");
    if (ref === null) throw new Error("no main ref");
    return ref.snapshot_id;
  } finally {
    db.close();
  }
}

function rebaseOpCount(): number {
  const db = openStoreDatabase(store);
  try {
    const row = db
      .prepare("SELECT COUNT(*) AS n FROM operations WHERE tool_name = 'avc-rebase'")
      .get() as { n: number };
    return row.n;
  } finally {
    db.close();
  }
}

async function landAndProcess(wsDir: string, name: string): Promise<number> {
  const submitted = await submitLanding(store, wsDir, row(name), { actor: "agent_d" });
  if (submitted.kind !== "queued") throw new Error("expected a queued landing");
  const res = await runWorkerOnce(store, { testCmd: "true", testTimeoutSec: 60 });
  expect(res.processed).toBe(true);
  expect(res.status).toBe("landed");
  return submitted.landing.id;
}

function setup(): void {
  root = mkdtempSync(join(tmpdir(), "avc-rebase-"));
  store = join(root, "store");
  initStore(store);
  const src = join(root, "src");
  write(join(src, "a.txt"), A);
  write(join(src, "b.txt"), B);
  importTree(store, src, {});
  wsOneDir = join(root, "one");
  wsTwoDir = join(root, "two");
  createWorkspace(store, { name: "one", actor: "agent_d", path: wsOneDir });
  createWorkspace(store, { name: "two", actor: "agent_d", path: wsTwoDir });
}

afterEach(() => {
  if (root !== null) rmSync(root, { recursive: true, force: true });
  root = null;
});

describe("avc rebase (T3.5)", () => {
  it("clean rebase pulls main changes in, keeps workspace changes, and lands as a no-op merge", async () => {
    setup();
    write(join(wsOneDir, "a.txt"), "line1\nONE\nline3\n");
    await landAndProcess(wsOneDir, "one");

    write(join(wsTwoDir, "b.txt"), "two-bee\n");
    const res = rebaseWorkspace(store, wsTwoDir, row("two"), { actor: "agent_d" });

    expect(res.conflicts).toEqual([]);
    expect(res.baseSnapshotId).toBe(mainSnapshotId());
    expect(row("two").base_snapshot_id).toBe(mainSnapshotId());
    expect(readFileSync(join(wsTwoDir, "a.txt"), "utf8")).toBe("line1\nONE\nline3\n");
    expect(readFileSync(join(wsTwoDir, "b.txt"), "utf8")).toBe("two-bee\n");
    expect(rebaseOpCount()).toBeGreaterThanOrEqual(1);

    // The next landing merges against the new base: nothing left to
    // merge from main, so the result manifest equals the workspace
    // snapshot manifest.
    const landingId = await landAndProcess(wsTwoDir, "two");
    const db = openStoreDatabase(store);
    try {
      const landing = getLanding(db, landingId);
      const resultSnap = getSnapshotOrThrow(db, landing.result_snapshot_id!);
      const wsSnap = getSnapshotOrThrow(db, landing.snapshot_id);
      expect(resultSnap.manifest_hash).toBe(wsSnap.manifest_hash);
      const mainEntries = entriesForSnapshot(store, getSnapshotOrThrow(db, mainSnapshotId()));
      expect(
        mainEntries.find((e) => e.path === "a.txt")?.hash,
      ).toBe(sha256Hex("line1\nONE\nline3\n"));
      expect(
        mainEntries.find((e) => e.path === "b.txt")?.hash,
      ).toBe(sha256Hex("two-bee\n"));
    } finally {
      db.close();
    }
  });

  it("conflicting rebase writes labelled markers, still moves the base, and records avc-rebase ops", async () => {
    setup();
    write(join(wsOneDir, "a.txt"), "line1\nONE\nline3\n");
    await landAndProcess(wsOneDir, "one");

    write(join(wsTwoDir, "a.txt"), "line1\nTWO\nline3\n");
    const res = rebaseWorkspace(store, wsTwoDir, row("two"), { actor: "agent_d" });

    expect(res.conflicts).toEqual([{ path: "a.txt", reason: "text" }]);
    const content = readFileSync(join(wsTwoDir, "a.txt"), "utf8");
    expect(content).toContain("<<<<<<< workspace");
    expect(content).toContain("||||||| base");
    expect(content).toContain(">>>>>>> main");
    expect(row("two").base_snapshot_id).toBe(mainSnapshotId());
    expect(rebaseOpCount()).toBeGreaterThanOrEqual(1);
  });
});
