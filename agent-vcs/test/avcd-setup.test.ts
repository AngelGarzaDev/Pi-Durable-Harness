import {
  chmodSync,
  existsSync,
  lstatSync,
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
import { initStore } from "../src/core/db.js";
import { scanTree } from "../src/core/scan.js";
import { readState } from "../src/core/state.js";
import { importTree } from "../src/core/workspaces.js";
import {
  setupDatasets,
  syncMain,
  type AvcdDeps,
  type ZfsLike,
} from "../src/daemon/ops.js";
import type { ZfsDiffEntry } from "../src/daemon/zfs.js";
import { FakeZfs } from "./fakes.js";

const PARENT = "faststore/avc";

let root: string;
let storeDir: string;
let fake: FakeZfs;
let deps: AvcdDeps;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "avc-setup-"));
  storeDir = join(root, "store");
  fake = new FakeZfs(join(root, "zfs"));
  deps = { storeDir, zfs: fake, parent: PARENT, wsMountRoot: join(root, "ws-mounts") };
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

/** Records every call (method + args) while delegating to a FakeZfs. */
class RecordingZfs implements ZfsLike {
  readonly calls: string[] = [];
  constructor(private readonly inner: FakeZfs) {}

  async create(name: string, props: Record<string, string> = {}): Promise<void> {
    this.calls.push(`create:${name}:${JSON.stringify(props)}`);
    return this.inner.create(name, props);
  }
  async snapshot(name: string): Promise<void> {
    this.calls.push(`snapshot:${name}`);
    return this.inner.snapshot(name);
  }
  async clone(snap: string, name: string, mountpoint: string): Promise<void> {
    this.calls.push(`clone:${snap}:${name}:${mountpoint}`);
    return this.inner.clone(snap, name, mountpoint);
  }
  async destroy(name: string, opts: { recursive?: boolean } = {}): Promise<void> {
    this.calls.push(`destroy:${name}`);
    return this.inner.destroy(name, opts);
  }
  async listSnapshots(dataset: string): Promise<string[]> {
    this.calls.push(`listSnapshots:${dataset}`);
    return this.inner.listSnapshots(dataset);
  }
  async exists(name: string): Promise<boolean> {
    this.calls.push(`exists:${name}`);
    return this.inner.exists(name);
  }
  async mountpoint(name: string): Promise<string> {
    this.calls.push(`mountpoint:${name}`);
    return this.inner.mountpoint(name);
  }
  async setMountpoint(name: string, mp: string): Promise<void> {
    this.calls.push(`setMountpoint:${name}:${mp}`);
    return this.inner.setMountpoint(name, mp);
  }
  async mount(name: string): Promise<void> {
    this.calls.push(`mount:${name}`);
    return this.inner.mount(name);
  }
  async diff(fromSnap: string, to: string): Promise<ZfsDiffEntry[]> {
    this.calls.push(`diff:${fromSnap}:${to}`);
    return this.inner.diff(fromSnap, to);
  }
}

function write(rootDir: string, rel: string, content: string): void {
  const full = join(rootDir, rel);
  mkdirSync(join(full, ".."), { recursive: true });
  writeFileSync(full, content);
}

describe("setupDatasets (T2.2)", () => {
  it("creates parent/store/main/ws/test with the exact argv sequence", async () => {
    const recording = new RecordingZfs(fake);
    const result = await setupDatasets({ ...deps, zfs: recording });

    expect(result).toEqual({
      parent: PARENT,
      storeDataset: `${PARENT}/store`,
      mainDataset: `${PARENT}/main`,
      wsDataset: `${PARENT}/ws`,
      testDataset: `${PARENT}/test`,
    });
    expect(recording.calls).toEqual([
      `exists:${PARENT}`,
      `create:${PARENT}:${JSON.stringify({ compression: "zstd", dedup: "off", atime: "off" })}`,
      `exists:${PARENT}/store`,
      `create:${PARENT}/store:${JSON.stringify({ mountpoint: storeDir })}`,
      `exists:${PARENT}/main`,
      `create:${PARENT}/main:{}`,
      `exists:${PARENT}/ws`,
      `create:${PARENT}/ws:{}`,
      `exists:${PARENT}/test`,
      `create:${PARENT}/test:{}`,
    ]);

    // Idempotent: a second run creates nothing.
    recording.calls.length = 0;
    await setupDatasets({ ...deps, zfs: recording });
    expect(recording.calls).toEqual([
      `exists:${PARENT}`,
      `exists:${PARENT}/store`,
      `mountpoint:${PARENT}/store`,
      `exists:${PARENT}/main`,
      `exists:${PARENT}/ws`,
      `exists:${PARENT}/test`,
    ]);
  });

  it("refuses when a Phase 1 store exists without a store dataset (never moves data)", async () => {
    initStore(storeDir);
    await expect(setupDatasets(deps)).rejects.toThrow(/never moves data/);
    expect(fake.datasets.size).toBe(0);
  });

  it("refuses when the store dataset is mounted somewhere else", async () => {
    await fake.create(`${PARENT}/store`, { mountpoint: join(root, "elsewhere") });
    await expect(setupDatasets(deps)).rejects.toThrow(/mounted at/);
    expect(fake.datasets.has(`${PARENT}/main`)).toBe(false);
  });
});

describe("syncMain (T2.2)", () => {
  function pick(entries: ReturnType<typeof scanTree>["entries"]) {
    return entries.map((e) => ({ path: e.path, mode: e.mode, hash: e.hash, size: e.size }));
  }

  it("mirrors ref main into the main dataset and snapshots main@s<id>", async () => {
    await setupDatasets(deps);
    initStore(storeDir);

    const src = join(root, "src");
    write(src, "hello.txt", "hello\n");
    write(src, "sub/world.md", "world\n");
    write(src, "run.sh", "echo hi\n");
    chmodSync(join(src, "run.sh"), 0o755);
    symlinkSync("hello.txt", join(src, "link"));

    const imported = importTree(storeDir, src, {});
    const result = await syncMain(deps);
    expect(result.snapshotId).toBe(imported.snapshotId);
    expect(result.manifestHash).toBe(imported.manifestHash);

    const mainMount = await fake.mountpoint(`${PARENT}/main`);
    expect(readFileSync(join(mainMount, "hello.txt"), "utf8")).toBe("hello\n");
    expect(readFileSync(join(mainMount, "sub/world.md"), "utf8")).toBe("world\n");
    expect(lstatSync(join(mainMount, "run.sh")).mode & 0o777).toBe(0o755);
    expect(readlinkSync(join(mainMount, "link"))).toBe("hello.txt");
    expect(readState(mainMount)?.snapshotId).toBe(imported.snapshotId);
    expect(await fake.listSnapshots(`${PARENT}/main`)).toEqual([
      `${PARENT}/main@s${imported.snapshotId}`,
    ]);
    // The mounted tree scans identical to the source tree.
    expect(pick(scanTree(mainMount, {}).entries)).toEqual(pick(scanTree(src, {}).entries));

    // Idempotent: same snapshot, no new zfs snapshot.
    const again = await syncMain(deps);
    expect(again.snapshotId).toBe(imported.snapshotId);
    expect(await fake.listSnapshots(`${PARENT}/main`)).toHaveLength(1);

    // A new import (change + delete + add) propagates on the next sync.
    write(src, "hello.txt", "changed\n");
    rmSync(join(src, "sub/world.md"));
    write(src, "new.txt", "new\n");
    const imported2 = importTree(storeDir, src, { force: true });
    await syncMain(deps);
    expect(readFileSync(join(mainMount, "hello.txt"), "utf8")).toBe("changed\n");
    expect(existsSync(join(mainMount, "sub/world.md"))).toBe(false);
    expect(readFileSync(join(mainMount, "new.txt"), "utf8")).toBe("new\n");
    expect(readState(mainMount)?.snapshotId).toBe(imported2.snapshotId);
    expect(await fake.listSnapshots(`${PARENT}/main`)).toEqual([
      `${PARENT}/main@s${imported.snapshotId}`,
      `${PARENT}/main@s${imported2.snapshotId}`,
    ]);
  });

  it("errors clearly when main was never imported", async () => {
    await setupDatasets(deps);
    initStore(storeDir);
    await expect(syncMain(deps)).rejects.toThrow(/no main snapshot/);
  });
});
