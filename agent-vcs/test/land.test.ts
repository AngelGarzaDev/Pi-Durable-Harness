import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { putBlob } from "../src/core/blobs.js";
import { initStore, openStoreDatabase } from "../src/core/db.js";
import {
  formatLandingText,
  getLanding,
  landingToJson,
  submitLanding,
  waitForLanding,
} from "../src/core/land.js";
import {
  createWorkspace,
  getSnapshotOrThrow,
  getWorkspaceByName,
  importTree,
  nowIso,
  type WorkspaceRow,
} from "../src/core/workspaces.js";

let root: string;
let storeDir: string;
let wsPath: string;

function rowFor(name: string): WorkspaceRow {
  const db = openStoreDatabase(storeDir);
  try {
    const row = getWorkspaceByName(db, name);
    if (!row) throw new Error(`workspace ${name} missing in test setup`);
    return row;
  } finally {
    db.close();
  }
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "avc-land-"));
  storeDir = join(root, "store");
  initStore(storeDir);
  const srcDir = join(root, "src");
  mkdirSync(srcDir, { recursive: true });
  writeFileSync(join(srcDir, "hello.txt"), "hello\n");
  importTree(storeDir, srcDir, {});
  wsPath = join(root, "ws-one");
  createWorkspace(storeDir, { name: "one", actor: "agent_d", path: wsPath });
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("submitLanding", () => {
  it("reports nothing-to-land on a fresh workspace", async () => {
    const row = rowFor("one");
    const res = await submitLanding(storeDir, wsPath, row, { actor: "agent_d" });
    expect(res.kind).toBe("nothing-to-land");
    if (res.kind === "nothing-to-land") {
      const db = openStoreDatabase(storeDir);
      try {
        const baseSnap = getSnapshotOrThrow(db, row.base_snapshot_id as number);
        expect(res.manifestHash).toBe(baseSnap.manifest_hash);
      } finally {
        db.close();
      }
    }
  });

  it("queues a landing after a change, with base = workspace base", async () => {
    const row = rowFor("one");
    writeFileSync(join(wsPath, "hello.txt"), "changed\n");
    const res = await submitLanding(storeDir, wsPath, row, { actor: "agent_d" });
    expect(res.kind).toBe("queued");
    if (res.kind === "queued") {
      expect(res.landing.status).toBe("queued");
      expect(res.landing.workspace_id).toBe(row.id);
      expect(res.landing.base_snapshot_id).toBe(row.base_snapshot_id);
      expect(res.landing.snapshot_id).not.toBe(row.base_snapshot_id);
    }
  });

  it("refuses a second landing while one is active (exit 3)", async () => {
    const row = rowFor("one");
    writeFileSync(join(wsPath, "hello.txt"), "changed\n");
    const first = await submitLanding(storeDir, wsPath, row, { actor: "agent_d" });
    expect(first.kind).toBe("queued");
    writeFileSync(join(wsPath, "hello.txt"), "changed again\n");
    await expect(
      submitLanding(storeDir, wsPath, row, { actor: "agent_d" }),
    ).rejects.toMatchObject({ code: "landing_active", exitCode: 3 });
  });
});

describe("getLanding / formatting", () => {
  async function queuedLandingId(): Promise<number> {
    const row = rowFor("one");
    writeFileSync(join(wsPath, "hello.txt"), "changed\n");
    const res = await submitLanding(storeDir, wsPath, row, { actor: "agent_d" });
    if (res.kind !== "queued") throw new Error("expected queued landing");
    return res.landing.id;
  }

  it("reads the latest landing overall and by id; unknown id is not found", async () => {
    const id = await queuedLandingId();
    const db = openStoreDatabase(storeDir);
    try {
      expect(getLanding(db).id).toBe(id);
      expect(getLanding(db, id).id).toBe(id);
      expect(() => getLanding(db, 9999)).toThrowError(/landing 9999 not found/);
    } finally {
      db.close();
    }
  });

  it("formats text and JSON with detail and test log on failure", async () => {
    const id = await queuedLandingId();
    const logHash = putBlob(storeDir, Buffer.from("test output\nboom\n"));
    const db = openStoreDatabase(storeDir);
    let row;
    try {
      db.prepare(
        "UPDATE landings SET status = 'failed', detail = 'tests failed', test_log_hash = ?, finished_at = ? WHERE id = ?",
      ).run(logHash, nowIso(), id);
      row = getLanding(db, id);
    } finally {
      db.close();
    }
    const text = formatLandingText(storeDir, row);
    expect(text).toContain(`landing #${id}`);
    expect(text).toContain("workspace: one");
    expect(text).toContain("status: failed");
    expect(text).toContain("tests failed");
    expect(text).toContain("boom");
    const json = landingToJson(storeDir, row);
    expect(json.status).toBe("failed");
    expect(json.workspaceName).toBe("one");
    expect(json.testLog).toContain("boom");
    expect(json.detail).toBe("tests failed");
  });

  it("waitForLanding polls until a terminal status", async () => {
    const id = await queuedLandingId();
    let calls = 0;
    const landed = await waitForLanding(storeDir, id, {
      pollMs: 1,
      sleep: async () => {
        calls += 1;
        if (calls === 1) {
          const db = openStoreDatabase(storeDir);
          try {
            db.prepare(
              "UPDATE landings SET status = 'landed', result_snapshot_id = snapshot_id, finished_at = ? WHERE id = ?",
            ).run(nowIso(), id);
          } finally {
            db.close();
          }
        }
      },
    });
    expect(landed.status).toBe("landed");
    expect(calls).toBe(1);
  });
});
