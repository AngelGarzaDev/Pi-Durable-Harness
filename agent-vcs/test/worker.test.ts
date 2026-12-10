import { afterEach, describe, expect, it, vi } from "vitest";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getBlob, sha256Hex } from "../src/core/blobs.js";
import { createWorkspaceRemote } from "../src/core/avcdClient.js";
import { initStore, openStoreDatabase } from "../src/core/db.js";
import { getLanding, submitLanding } from "../src/core/land.js";
import type { ManifestEntry } from "../src/core/manifest.js";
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
import { runWorkerLoop, runWorkerOnce } from "../src/core/worker.js";
import { createAvcdServer } from "../src/daemon/main.js";
import { setupDatasets } from "../src/daemon/ops.js";
import { FakeZfs } from "./fakes.js";

const TOKEN = "test-token";
const PARENT = "faststore/avc";
const A = "line1\nline2\nline3\n";
const B = "bee\n";

let root: string | null = null;
let store: string;
let mainSnapshotId: number;
let server: { close: () => Promise<void> } | null = null;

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

function setupLocal(): Setup {
  root = mkdtempSync(join(tmpdir(), "avc-worker-"));
  store = join(root, "store");
  initStore(store);
  const src = join(root, "src");
  mkdirSync(src, { recursive: true });
  write(join(src, "a.txt"), A);
  write(join(src, "b.txt"), B);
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

function mainEntries(): ManifestEntry[] {
  const db = openStoreDatabase(store);
  try {
    const ref = getRef(db, "main")!;
    return entriesForSnapshot(store, getSnapshotOrThrow(db, ref.snapshot_id));
  } finally {
    db.close();
  }
}

function entryHash(entries: ManifestEntry[], path: string): string | undefined {
  return entries.find((e) => e.path === path)?.hash;
}

async function landEdit(
  wsDir: string,
  ws: WorkspaceRow,
  file: string,
  content: string,
): Promise<number> {
  writeFileSync(join(wsDir, file), content);
  const res = await submitLanding(store, wsDir, ws, { actor: "agent_d" });
  expect(res.kind).toBe("queued");
  return res.kind === "queued" ? res.landing.id : -1;
}

afterEach(async () => {
  vi.restoreAllMocks();
  if (server) await server.close();
  server = null;
  if (root) rmSync(root, { recursive: true, force: true });
  root = null;
});

describe("landing worker (T3.3)", () => {
  it("passing tests land the merge and advance main", async () => {
    const { wsOneDir, wsOne } = setupLocal();
    const landingId = await landEdit(wsOneDir, wsOne, "a.txt", "line1\nONE\nline3\n");

    const res = await runWorkerOnce(store, { testCmd: "true", testTimeoutSec: 60 });
    expect(res.processed).toBe(true);
    expect(res.landingId).toBe(landingId);
    expect(res.status).toBe("landed");

    const db = openStoreDatabase(store);
    try {
      const landing = getLanding(db, landingId);
      expect(landing.status).toBe("landed");
      expect(landing.result_snapshot_id).toBe(getRef(db, "main")!.snapshot_id);
      expect(getWorkspaceByName(db, "one")!.status).toBe("landed");
    } finally {
      db.close();
    }
    expect(entryHash(mainEntries(), "a.txt")).toBe(
      sha256Hex(Buffer.from("line1\nONE\nline3\n")),
    );
  });

  it("failing tests mark failed with the combined log; main untouched", async () => {
    const { wsOneDir, wsOne } = setupLocal();
    const landingId = await landEdit(wsOneDir, wsOne, "a.txt", "line1\nBAD\nline3\n");

    const res = await runWorkerOnce(store, {
      testCmd: "echo out-line; echo err-line >&2; exit 3",
      testTimeoutSec: 60,
    });
    expect(res.status).toBe("failed");

    const db = openStoreDatabase(store);
    try {
      const landing = getLanding(db, landingId);
      expect(landing.status).toBe("failed");
      expect(landing.test_log_hash).not.toBeNull();
      const log = getBlob(store, landing.test_log_hash!).toString("utf8");
      expect(log).toContain("out-line");
      expect(log).toContain("err-line");
      expect(getRef(db, "main")!.snapshot_id).toBe(mainSnapshotId);
    } finally {
      db.close();
    }
  });

  it("test timeout marks failed", async () => {
    const { wsOneDir, wsOne } = setupLocal();
    const landingId = await landEdit(wsOneDir, wsOne, "a.txt", "line1\nSLOW\nline3\n");

    const t0 = Date.now();
    const res = await runWorkerOnce(store, {
      testCmd: "sleep 10",
      testTimeoutSec: 1,
    });
    expect(Date.now() - t0).toBeLessThan(9000);
    expect(res.status).toBe("failed");

    const db = openStoreDatabase(store);
    try {
      const landing = getLanding(db, landingId);
      expect(landing.status).toBe("failed");
      const log = getBlob(store, landing.test_log_hash!).toString("utf8");
      expect(log).toContain("timed out");
    } finally {
      db.close();
    }
  });

  it("conflicting second landing is a conflict and tests never run", async () => {
    const { wsOneDir, wsOne, wsTwoDir, wsTwo } = setupLocal();
    await landEdit(wsOneDir, wsOne, "a.txt", "line1\nONE\nline3\n");
    const secondId = await landEdit(wsTwoDir, wsTwo, "a.txt", "line1\nTWO\nline3\n");

    const first = await runWorkerOnce(store, { testCmd: "true", testTimeoutSec: 60 });
    expect(first.status).toBe("landed");

    const second = await runWorkerOnce(store, {
      testCmd: "echo SHOULD_NOT_RUN; exit 0",
      testTimeoutSec: 60,
    });
    expect(second.status).toBe("conflict");
    expect(second.landingId).toBe(secondId);

    const db = openStoreDatabase(store);
    try {
      const landing = getLanding(db, secondId);
      expect(landing.status).toBe("conflict");
      expect(landing.test_log_hash).toBeNull();
      expect(JSON.parse(landing.detail ?? "[]")).toEqual([
        { path: "a.txt", reason: "text" },
      ]);
    } finally {
      db.close();
    }
    expect(entryHash(mainEntries(), "a.txt")).toBe(
      sha256Hex(Buffer.from("line1\nONE\nline3\n")),
    );
  });

  it("two workspaces editing different files both land, in order", async () => {
    const { wsOneDir, wsOne, wsTwoDir, wsTwo } = setupLocal();
    await landEdit(wsOneDir, wsOne, "a.txt", "line1\nONE\nline3\n");
    await landEdit(wsTwoDir, wsTwo, "b.txt", "two-bee\n");

    const r1 = await runWorkerOnce(store, { testCmd: "true", testTimeoutSec: 60 });
    const r2 = await runWorkerOnce(store, { testCmd: "true", testTimeoutSec: 60 });
    expect(r1.status).toBe("landed");
    expect(r2.status).toBe("landed");

    const entries = mainEntries();
    expect(entryHash(entries, "a.txt")).toBe(
      sha256Hex(Buffer.from("line1\nONE\nline3\n")),
    );
    expect(entryHash(entries, "b.txt")).toBe(sha256Hex(Buffer.from("two-bee\n")));
  });

  it("a landing stuck in merging is reset and processed", async () => {
    const { wsOne } = setupLocal();
    const db = openStoreDatabase(store);
    let landingId: number;
    try {
      const info = db
        .prepare(
          "INSERT INTO landings (workspace_id, snapshot_id, base_snapshot_id, status, created_at) VALUES (?, ?, ?, 'merging', ?)",
        )
        .run(wsOne.id, wsOne.base_snapshot_id, wsOne.base_snapshot_id, nowIso());
      landingId = Number(info.lastInsertRowid);
    } finally {
      db.close();
    }

    const res = await runWorkerOnce(store, { testCmd: "true", testTimeoutSec: 60 });
    expect(res.processed).toBe(true);
    expect(res.landingId).toBe(landingId);
    expect(res.status).toBe("landed");
  });

  it("loop mode retries a failed sync hook next iteration", async () => {
    const { wsOneDir, wsOne } = setupLocal();
    await landEdit(wsOneDir, wsOne, "a.txt", "line1\nONE\nline3\n");

    let syncCalls = 0;
    const hooks = {
      syncMain: async () => {
        syncCalls += 1;
        if (syncCalls < 2) throw new Error("sync down");
      },
    };
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const sleep = vi.fn(async () => {
      throw new Error("stop-loop");
    });

    await expect(
      runWorkerLoop(store, {
        testCmd: "true",
        testTimeoutSec: 60,
        hooks,
        sleep,
        pollMs: 1,
      }),
    ).rejects.toThrow("stop-loop");
    expect(syncCalls).toBe(2);
    expect(errSpy.mock.calls.some((c) => String(c[0]).includes("sync down"))).toBe(true);
  });

  it("with an avcd socket the test tree is remote and always removed", async () => {
    root = mkdtempSync(join(tmpdir(), "avc-worker-sock-"));
    store = join(root, "store");
    const wsMountRoot = join(root, "ws-mounts");
    const fake = new FakeZfs(join(root, "zfs"));
    const deps = {
      storeDir: store,
      zfs: fake,
      parent: PARENT,
      wsMountRoot,
    };
    await setupDatasets(deps);
    initStore(store);
    const src = join(root, "src");
    mkdirSync(src, { recursive: true });
    write(join(src, "a.txt"), A);
    write(join(src, "b.txt"), B);
    mainSnapshotId = importTree(store, src, {}).snapshotId;

    const srv = createAvcdServer({ deps, token: TOKEN, logger: () => {} });
    server = srv;
    const socket = join(root, "avcd.sock");
    await srv.listen(socket);

    const created = await createWorkspaceRemote(socket, TOKEN, {
      name: "one",
      actor: "agent_d",
    });
    writeFileSync(join(created.path, "a.txt"), "socketline\nline2\nline3\n");

    const db = openStoreDatabase(store);
    let row: WorkspaceRow;
    try {
      row = getWorkspaceByName(db, "one")!;
    } finally {
      db.close();
    }
    const sub = await submitLanding(store, created.path, row, { actor: "agent_d" });
    expect(sub.kind).toBe("queued");

    const res = await runWorkerOnce(store, {
      testCmd: "grep -q socketline a.txt",
      testTimeoutSec: 60,
      avcdSocket: socket,
      avcdToken: TOKEN,
    });
    expect(res.status).toBe("landed");
    expect(await fake.exists(`${PARENT}/test/1`)).toBe(false);
  });
});
