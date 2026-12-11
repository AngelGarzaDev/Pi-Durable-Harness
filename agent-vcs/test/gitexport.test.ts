import { execFileSync } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { initStore, openStoreDatabase } from "../src/core/db.js";
import { exportMain } from "../src/core/gitexport.js";
import { submitLanding } from "../src/core/land.js";
import { scanTree } from "../src/core/scan.js";
import {
  createWorkspace,
  entriesForSnapshot,
  getSnapshotOrThrow,
  getWorkspaceByName,
  importTree,
  type SnapshotRow,
  type WorkspaceRow,
} from "../src/core/workspaces.js";
import { runWorkerOnce } from "../src/core/worker.js";

const A = "line1\nline2\nline3\n";
const B = "bee\n";

let root: string | null = null;
let store: string;
let wt: string;

function git(dir: string, ...args: string[]): string {
  return execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" }).trim();
}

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

function snapshotRow(id: number): SnapshotRow {
  const db = openStoreDatabase(store);
  try {
    return getSnapshotOrThrow(db, id);
  } finally {
    db.close();
  }
}

function exportedRow(
  snapshotId: number,
): { commit_sha: string; pushed_at: string | null } | undefined {
  const db = openStoreDatabase(store);
  try {
    return db
      .prepare("SELECT commit_sha, pushed_at FROM git_exports WHERE snapshot_id = ?")
      .get(snapshotId) as { commit_sha: string; pushed_at: string | null } | undefined;
  } finally {
    db.close();
  }
}

async function land(wsDir: string, name: string): Promise<void> {
  const submitted = await submitLanding(store, wsDir, row(name), { actor: "agent_d" });
  if (submitted.kind !== "queued") throw new Error("expected a queued landing");
  const res = await runWorkerOnce(store, { testCmd: "true", testTimeoutSec: 60 });
  expect(res.processed).toBe(true);
  expect(res.status).toBe("landed");
}

afterEach(() => {
  if (root !== null) rmSync(root, { recursive: true, force: true });
  root = null;
});

describe("avc git-export (T3.6)", () => {
  it("replays two landings as two commits whose trees match the snapshots, then is a no-op", async () => {
    root = mkdtempSync(join(tmpdir(), "avc-gitexport-"));
    store = join(root, "store");
    initStore(store);
    wt = join(root, "wt");
    mkdirSync(wt, { recursive: true });
    git(wt, "init", "--initial-branch=main");
    git(wt, "config", "user.email", "agent_d@avc.local");
    git(wt, "config", "user.name", "agent_d");
    write(join(wt, "a.txt"), A);
    write(join(wt, "b.txt"), B);
    git(wt, "add", "-A");
    git(wt, "commit", "-m", "initial");
    const c0 = git(wt, "rev-parse", "HEAD");

    const imported = importTree(store, wt, { gitSha: c0 });
    expect(exportedRow(imported.snapshotId)?.commit_sha).toBe(c0);

    const wsOne = join(root, "one");
    createWorkspace(store, { name: "one", actor: "agent_d", path: wsOne });
    write(join(wsOne, "a.txt"), "line1\nONE\nline3\n");
    await land(wsOne, "one");

    const wsTwo = join(root, "two");
    createWorkspace(store, { name: "two", actor: "agent_d", path: wsTwo });
    write(join(wsTwo, "b.txt"), "two-bee\n");
    await land(wsTwo, "two");

    const res = exportMain(store, wt, { actor: "agent_d" });
    expect(res.exported).toHaveLength(2);
    for (const e of res.exported) {
      expect(exportedRow(e.snapshotId)?.commit_sha).toBe(e.commitSha);
      expect(e.pushed).toBe(false);
    }

    const subjects = git(wt, "log", "--format=%s", "-3").split("\n");
    expect(subjects).toEqual(["avc: land two (#2)", "avc: land one (#1)", "initial"]);
    expect(git(wt, "log", "-1", "--format=%an|%ae")).toBe("agent_d|agent_d@avc.local");

    for (const e of res.exported) {
      const co = join(root, `co-${e.snapshotId}`);
      git(wt, "worktree", "add", "--detach", co, e.commitSha);
      try {
        const scanned = scanTree(co, {}).entries
          .filter((x) => x.path !== ".git")
          .map((x) => ({
            path: x.path,
            mode: x.mode,
            hash: x.hash,
          }));
        expect(scanned).toEqual(entriesForSnapshot(store, snapshotRow(e.snapshotId)));
      } finally {
        git(wt, "worktree", "remove", "--force", co);
        rmSync(co, { recursive: true, force: true });
      }
    }

    const again = exportMain(store, wt, { actor: "agent_d" });
    expect(again.exported).toEqual([]);
    expect(again.head).toBe(git(wt, "rev-parse", "HEAD"));

    // Dirty worktree: refuses.
    write(join(wt, "a.txt"), "dirty\n");
    let caught: unknown;
    try {
      exportMain(store, wt, { actor: "agent_d" });
    } catch (err) {
      caught = err;
    }
    expect(caught).toMatchObject({ code: "usage", exitCode: 1 });
    git(wt, "checkout", "--", "a.txt");

    // HEAD moved past the last exported commit: refuses.
    write(join(wt, "a.txt"), "manual\n");
    git(wt, "add", "-A");
    git(wt, "commit", "-m", "manual");
    caught = undefined;
    try {
      exportMain(store, wt, { actor: "agent_d" });
    } catch (err) {
      caught = err;
    }
    expect(caught).toMatchObject({ code: "usage", exitCode: 1 });
    git(wt, "reset", "--hard", res.head);
  });

  it("--push exports to a bare remote branch and stamps pushed_at", async () => {
    root = mkdtempSync(join(tmpdir(), "avc-gitexport-push-"));
    store = join(root, "store");
    initStore(store);
    wt = join(root, "wt");
    mkdirSync(wt, { recursive: true });
    git(wt, "init", "--initial-branch=main");
    git(wt, "config", "user.email", "agent_d@avc.local");
    git(wt, "config", "user.name", "agent_d");
    write(join(wt, "a.txt"), A);
    git(wt, "add", "-A");
    git(wt, "commit", "-m", "initial");
    const c0 = git(wt, "rev-parse", "HEAD");

    const bare = join(root, "bare.git");
    execFileSync("git", ["init", "--bare", bare], { encoding: "utf8" });
    const gitBare = (...args: string[]): string =>
      execFileSync("git", ["--git-dir", bare, ...args], { encoding: "utf8" }).trim();
    git(wt, "remote", "add", "origin", bare);

    const imported = importTree(store, wt, { gitSha: c0 });
    expect(exportedRow(imported.snapshotId)?.commit_sha).toBe(c0);
    expect(exportedRow(imported.snapshotId)?.pushed_at).toBeNull();

    const wsOne = join(root, "one");
    createWorkspace(store, { name: "one", actor: "agent_d", path: wsOne });
    write(join(wsOne, "a.txt"), "line1\nONE\nline3\n");
    await land(wsOne, "one");

    const res = exportMain(store, wt, { actor: "agent_d", push: true, branch: "avc-trial" });
    expect(res.exported).toHaveLength(1);
    const e = res.exported[0]!;
    expect(e.pushed).toBe(true);
    expect(e.commitSha).toBe(res.head);
    expect(exportedRow(e.snapshotId)?.pushed_at).toBeTypeOf("string");
    // The import-root row is stamped too (it was exported but never pushed).
    expect(exportedRow(imported.snapshotId)?.pushed_at).toBeTypeOf("string");

    expect(gitBare("rev-parse", "avc-trial")).toBe(res.head);
    expect(gitBare("log", "--format=%s", "avc-trial").split("\n")).toEqual([
      "avc: land one (#1)",
      "initial",
    ]);
    expect(gitBare("show", "avc-trial:a.txt")).toBe("line1\nONE\nline3");
    expect(git(wt, "status", "--porcelain")).toBe("");

    // Re-export with --push is a no-op and keeps the stamp.
    const again = exportMain(store, wt, { actor: "agent_d", push: true, branch: "avc-trial" });
    expect(again.exported).toEqual([]);
    expect(again.head).toBe(res.head);
    expect(exportedRow(e.snapshotId)?.pushed_at).toBeTypeOf("string");
  });
});
