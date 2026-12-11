import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  checkpointWorkspaceRemote,
  createWorkspaceRemote,
} from "../src/core/avcdClient.js";
import { initStore, openStoreDatabase } from "../src/core/db.js";
import { recordChanges, recordChangesAsync } from "../src/core/record.js";
import { getWorkspaceByName, importTree, type WorkspaceRow } from "../src/core/workspaces.js";
import { createAvcdServer, type AvcdServerHandle } from "../src/daemon/main.js";
import { setupDatasets, type AvcdDeps } from "../src/daemon/ops.js";
import { FakeZfs } from "./fakes.js";

const PARENT = "faststore/avc";
const TOKEN = "test-token";

let root: string;
let storeDir: string;
let wsMountRoot: string;
let fake: FakeZfs;
let deps: AvcdDeps;
let server: AvcdServerHandle;
let socket: string;

function write(rootDir: string, rel: string, content: string): void {
  const full = join(rootDir, rel);
  mkdirSync(join(full, ".."), { recursive: true });
  writeFileSync(full, content);
}

function rowFor(name: string): WorkspaceRow {
  const db = openStoreDatabase(storeDir);
  try {
    const row = getWorkspaceByName(db, name);
    if (row === null) throw new Error(`no workspace ${name}`);
    return row;
  } finally {
    db.close();
  }
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "avc-checkpoint-"));
  storeDir = join(root, "store");
  wsMountRoot = join(root, "ws-mounts");
  fake = new FakeZfs(join(root, "zfs"));
  deps = { storeDir, zfs: fake, parent: PARENT, wsMountRoot };

  await setupDatasets(deps);
  initStore(storeDir);

  const srcDir = join(root, "src");
  write(srcDir, "hello.txt", "hello\n");
  write(srcDir, "sub/world.md", "world\n");
  write(srcDir, "run.sh", "echo hi\n");
  chmodSync(join(srcDir, "run.sh"), 0o755);
  symlinkSync("hello.txt", join(srcDir, "link"));
  importTree(storeDir, srcDir, {});

  server = createAvcdServer({ deps, token: TOKEN, logger: () => {} });
  socket = join(root, "avcd.sock");
  await server.listen(socket);
});

afterEach(async () => {
  await server.close();
  rmSync(root, { recursive: true, force: true });
});

describe("avcd checkpoint record (T2.5)", () => {
  it("records exactly the checkpointed paths (change + rename), nothing else", async () => {
    const ws = await createWorkspaceRemote(socket, TOKEN, { name: "one", actor: "agent_d" });
    const wsPath = ws.path;
    write(wsPath, "hello.txt", "hello again\n");
    renameSync(join(wsPath, "sub/world.md"), join(wsPath, "sub/renamed.md"));

    const row = rowFor("one");
    const res = await recordChangesAsync(storeDir, wsPath, row, [], {
      actor: "agent_d",
      avcdSocket: socket,
      avcdToken: TOKEN,
    });
    const ops = res.operations.map((o) => `${o.kind} ${o.path}`).sort();
    expect(ops).toEqual(["delete sub/world.md", "write hello.txt", "write sub/renamed.md"]);

    // A second checkpointed record sees no changes (avc's own .avc
    // state rewrite between the two calls is not a tracked change).
    const none = await recordChangesAsync(storeDir, wsPath, row, [], {
      actor: "agent_d",
      avcdSocket: socket,
      avcdToken: TOKEN,
    });
    expect(none.operations).toEqual([]);
  });

  it("checkpoint returns changed paths and keeps only the newest two @r snapshots", async () => {
    const ws = await createWorkspaceRemote(socket, TOKEN, { name: "one", actor: "agent_d" });
    write(ws.path, "run.sh", "echo bye\n");

    const cp = await checkpointWorkspaceRemote(socket, TOKEN, "one");
    expect(cp.changedPaths).toEqual(["run.sh"]);
    expect(cp.snapshot).toBe("r1");

    for (let i = 0; i < 3; i++) {
      await checkpointWorkspaceRemote(socket, TOKEN, "one");
    }
    const snaps = await fake.listSnapshots(`${PARENT}/ws/one`);
    const rSnaps = snaps.filter((s) => /@r\d+$/.test(s));
    expect(rSnaps).toHaveLength(2);
    expect(rSnaps.some((s) => s.endsWith("@r4"))).toBe(true);
  });

  it("checkpoint of an unknown workspace is workspace_not_found", async () => {
    await expect(checkpointWorkspaceRemote(socket, TOKEN, "nope")).rejects.toMatchObject({
      code: "workspace_not_found",
    });
  });

  it("falls back to a full scan when the daemon is unreachable", async () => {
    const ws = await createWorkspaceRemote(socket, TOKEN, { name: "one", actor: "agent_d" });
    write(ws.path, "hello.txt", "changed again\n");
    const row = rowFor("one");

    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    let ops: string[];
    let messages: string[] = [];
    try {
      const res = await recordChangesAsync(storeDir, ws.path, row, [], {
        actor: "agent_d",
        avcdSocket: join(root, "nope.sock"),
        avcdToken: TOKEN,
      });
      ops = res.operations.map((o) => `${o.kind} ${o.path}`);
      messages = spy.mock.calls.map((c) => String(c[0]));
    } finally {
      spy.mockRestore();
    }
    expect(ops).toEqual(["write hello.txt"]);
    expect(messages.some((m) => m.includes("falling back to full scan"))).toBe(true);
  });

  it("path-scoped record still works alongside the socket (run.sh recorded explicitly)", async () => {
    const ws = await createWorkspaceRemote(socket, TOKEN, { name: "one", actor: "agent_d" });
    write(ws.path, "run.sh", "echo explicit\n");
    const row = rowFor("one");
    const res = recordChanges(storeDir, ws.path, row, ["run.sh"], { actor: "agent_d" });
    expect(res.operations.map((o) => `${o.kind} ${o.path}`)).toEqual(["write run.sh"]);
  });
});
