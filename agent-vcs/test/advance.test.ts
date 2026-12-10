import { afterEach, describe, expect, it, vi } from "vitest";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { initStore, openStoreDatabase } from "../src/core/db.js";
import { putBlob } from "../src/core/blobs.js";
import { serializeManifest, type ManifestEntry } from "../src/core/manifest.js";
import {
  createWorkspace,
  entriesForSnapshot,
  getRef,
  getSnapshotOrThrow,
  getWorkspaceByName,
  importTree,
  nowIso,
  type WorkspaceRow,
} from "../src/core/workspaces.js";
import { getLanding } from "../src/core/land.js";
import { advanceMain } from "../src/core/advance.js";

let root: string | null = null;
let store: string;
let mainSnapshotId: number;

function write(path: string, content: string): void {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, content);
}

interface Setup {
  wsOneDir: string;
  wsOne: WorkspaceRow;
  wsTwoDir: string;
  wsTwo: WorkspaceRow;
}

function setup(): Setup {
  root = mkdtempSync(join(tmpdir(), "avc-advance-"));
  store = join(root, "store");
  initStore(store);
  const src = join(root, "src");
  mkdirSync(src, { recursive: true });
  write(join(src, "a.txt"), "base\n");
  write(join(src, "run.sh"), "#!/bin/sh\necho hi\n");
  chmodSync(join(src, "run.sh"), 0o755);
  mainSnapshotId = importTree(store, src, {}).snapshotId;

  const wsOneDir = join(root, "ws-one");
  createWorkspace(store, { name: "one", actor: "agent_d", path: wsOneDir });
  const wsTwoDir = join(root, "ws-two");
  createWorkspace(store, { name: "two", actor: "agent_d", path: wsTwoDir });

  const db = openStoreDatabase(store);
  try {
    return {
      wsOneDir,
      wsOne: getWorkspaceByName(db, "one")!,
      wsTwoDir,
      wsTwo: getWorkspaceByName(db, "two")!,
    };
  } finally {
    db.close();
  }
}

/** Build a result manifest: main entries with a.txt replaced by `content`. */
function resultManifestFor(content: string): string {
  const db = openStoreDatabase(store);
  try {
    const mainSnap = getSnapshotOrThrow(db, mainSnapshotId);
    const entries: ManifestEntry[] = entriesForSnapshot(store, mainSnap).map(
      (e) => (e.path === "a.txt" ? { ...e, hash: putBlob(store, Buffer.from(content)) } : e),
    );
    return putBlob(store, Buffer.from(serializeManifest(entries)));
  } finally {
    db.close();
  }
}

function insertTestingLanding(ws: WorkspaceRow): number {
  const db = openStoreDatabase(store);
  try {
    const ts = nowIso();
    const info = db
      .prepare(
        "INSERT INTO landings (workspace_id, snapshot_id, base_snapshot_id, status, created_at) VALUES (?, ?, ?, 'testing', ?)",
      )
      .run(ws.id, ws.base_snapshot_id, ws.base_snapshot_id, ts);
    return Number(info.lastInsertRowid);
  } finally {
    db.close();
  }
}

afterEach(() => {
  vi.restoreAllMocks();
  if (root) rmSync(root, { recursive: true, force: true });
  root = null;
});

describe("advanceMain (T3.4)", () => {
  it("lands: inserts main snapshot, CASes ref, marks landing + workspace landed", async () => {
    const { wsOne } = setup();
    const manifestHash = resultManifestFor("one change\n");
    const landingId = insertTestingLanding(wsOne);

    const db = openStoreDatabase(store);
    const landing = getLanding(db, landingId);
    db.close();

    const res = await advanceMain(store, landing, manifestHash, mainSnapshotId);
    expect(res.landed).toBe(true);
    expect(res.snapshotId).not.toBeNull();
    expect(res.synced).toBe(false);
    expect(res.exported).toBe(false);

    const db2 = openStoreDatabase(store);
    try {
      const ref = getRef(db2, "main")!;
      expect(ref.snapshot_id).toBe(res.snapshotId);
      const snap = getSnapshotOrThrow(db2, res.snapshotId!);
      expect(snap.workspace_id).toBeNull();
      expect(snap.parent_id).toBe(mainSnapshotId);
      expect(snap.manifest_hash).toBe(manifestHash);
      expect(snap.label).toBe(`land #${landingId}`);
      const landed = getLanding(db2, landingId);
      expect(landed.status).toBe("landed");
      expect(landed.result_snapshot_id).toBe(res.snapshotId);
      expect(landed.finished_at).not.toBeNull();
      expect(getWorkspaceByName(db2, "one")!.status).toBe("landed");
    } finally {
      db2.close();
    }
  });

  it("CAS failure requeues the landing and leaves main untouched", async () => {
    const { wsOne, wsTwo } = setup();
    // Landing 1 advances main.
    const hash1 = resultManifestFor("one change\n");
    const id1 = insertTestingLanding(wsOne);
    let db = openStoreDatabase(store);
    const landing1 = getLanding(db, id1);
    db.close();
    const res1 = await advanceMain(store, landing1, hash1, mainSnapshotId);
    expect(res1.landed).toBe(true);

    // Landing 2 merges against the old main: CAS must fail.
    const hash2 = resultManifestFor("two change\n");
    const id2 = insertTestingLanding(wsTwo);
    db = openStoreDatabase(store);
    const landing2 = getLanding(db, id2);
    db.close();
    const res2 = await advanceMain(store, landing2, hash2, mainSnapshotId);
    expect(res2.landed).toBe(false);
    expect(res2.snapshotId).toBeNull();

    const db2 = openStoreDatabase(store);
    try {
      expect(getRef(db2, "main")!.snapshot_id).toBe(res1.snapshotId);
      const l2 = getLanding(db2, id2);
      expect(l2.status).toBe("queued");
      expect(l2.result_snapshot_id).toBeNull();
      expect(l2.finished_at).toBeNull();
      expect(getWorkspaceByName(db2, "two")!.status).toBe("active");
    } finally {
      db2.close();
    }
  });

  it("hook failures are logged and reported, never undo the landing", async () => {
    const { wsOne } = setup();
    const manifestHash = resultManifestFor("hooked\n");
    const landingId = insertTestingLanding(wsOne);
    const db = openStoreDatabase(store);
    const landing = getLanding(db, landingId);
    db.close();

    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const syncHook = vi.fn(async () => {
      throw new Error("sync boom");
    });
    const exportHook = vi.fn(async () => {});
    const res = await advanceMain(store, landing, manifestHash, mainSnapshotId, {
      syncMain: syncHook,
      exportGit: exportHook,
    });
    expect(res.landed).toBe(true);
    expect(res.synced).toBe(false);
    expect(res.exported).toBe(true);
    expect(syncHook).toHaveBeenCalledTimes(1);
    expect(exportHook).toHaveBeenCalledTimes(1);
    expect(errSpy.mock.calls.some((c) => String(c[0]).includes("sync boom"))).toBe(true);

    const db2 = openStoreDatabase(store);
    try {
      expect(getLanding(db2, landingId).status).toBe("landed");
      expect(getRef(db2, "main")!.snapshot_id).toBe(res.snapshotId);
    } finally {
      db2.close();
    }
  });
});
