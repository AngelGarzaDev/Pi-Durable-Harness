/**
 * FakeZfs: a functional in-filesystem stand-in for the Zfs wrapper,
 * implementing the same ZfsLike shape `ops.ts` depends on.
 *
 * Datasets are directories under `rootDir` (or at an explicit
 * `mountpoint` property). Snapshots are directory copies under
 * `<rootDir>/.snapshots/<dataset path>/<snap name>`. `diff` compares
 * the from-snapshot tree with the to-tree and reports F/@ entries
 * (no rename detection: a rename shows as delete + add).
 */
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { join } from "node:path";
import type { ZfsLike } from "../src/daemon/ops.js";
import type { ZfsDiffEntry } from "../src/daemon/zfs.js";

interface TreeEntry {
  type: "F" | "@";
  /** Hex-encoded content for files. */
  content?: string;
  /** Link target for symlinks. */
  target?: string;
  mode?: string;
}

/** Recursive copy that preserves symlink targets verbatim (fs.cpSync rewrites relative targets to absolute source paths, which would corrupt link hashes). */
function copyTreePreserving(src: string, dest: string): void {
  mkdirSync(dest, { recursive: true });
  for (const name of readdirSync(src)) {
    const s = join(src, name);
    const d = join(dest, name);
    const stat = lstatSync(s);
    if (stat.isSymbolicLink()) {
      symlinkSync(readlinkSync(s), d);
    } else if (stat.isDirectory()) {
      copyTreePreserving(s, d);
    } else if (stat.isFile()) {
      copyFileSync(s, d);
      chmodSync(d, stat.mode & 0o777);
    }
  }
}

function collectTree(rootDir: string, dir: string, out: Map<string, TreeEntry>): void {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const rel = full.slice(rootDir.length + 1);
    const stat = lstatSync(full);
    if (stat.isSymbolicLink()) {
      out.set(rel, { type: "@", target: readlinkSync(full) });
    } else if (stat.isDirectory()) {
      collectTree(rootDir, full, out);
    } else if (stat.isFile()) {
      out.set(rel, {
        type: "F",
        content: readFileSync(full).toString("hex"),
        mode: (stat.mode & 0o111) !== 0 ? "755" : "644",
      });
    }
  }
}

export class FakeZfs implements ZfsLike {
  /** dataset name -> directory holding its tree */
  readonly datasets = new Map<string, string>();
  /** snapshot full name (`ds@snap`) -> directory holding its tree */
  readonly snaps = new Map<string, string>();
  /** dataset name -> mountpoint path */
  readonly mounts = new Map<string, string>();

  constructor(private readonly rootDir: string) {}

  private defaultPath(name: string): string {
    return join(this.rootDir, ...name.split("/"));
  }

  private snapPath(name: string): string {
    const parts = name.replace("@", "/").split("/");
    return join(this.rootDir, ".snapshots", ...parts);
  }

  async create(name: string, props: Record<string, string> = {}): Promise<void> {
    const path = props.mountpoint ?? this.defaultPath(name);
    mkdirSync(path, { recursive: true });
    this.datasets.set(name, path);
    this.mounts.set(name, path);
  }

  async snapshot(name: string): Promise<void> {
    const dataset = name.split("@")[0] as string;
    const src = this.datasets.get(dataset);
    if (src === undefined) throw new Error(`dataset ${dataset} does not exist`);
    const dest = this.snapPath(name);
    rmSync(dest, { recursive: true, force: true });
    copyTreePreserving(src, dest);
    this.snaps.set(name, dest);
  }

  async clone(snap: string, name: string, mountpoint: string): Promise<void> {
    const src = this.snaps.get(snap);
    if (src === undefined) throw new Error(`snapshot ${snap} does not exist`);
    mkdirSync(mountpoint, { recursive: true });
    copyTreePreserving(src, mountpoint);
    this.datasets.set(name, mountpoint);
    this.mounts.set(name, mountpoint);
  }

  async destroy(name: string, opts: { recursive?: boolean } = {}): Promise<void> {
    if (name.includes("@")) {
      const path = this.snaps.get(name);
      if (path !== undefined) rmSync(path, { recursive: true, force: true });
      this.snaps.delete(name);
      return;
    }
    const path = this.datasets.get(name);
    if (path === undefined) throw new Error(`dataset ${name} does not exist`);
    rmSync(path, { recursive: true, force: true });
    this.datasets.delete(name);
    this.mounts.delete(name);
    if (opts.recursive) {
      for (const snap of [...this.snaps.keys()]) {
        if (snap.startsWith(`${name}@`)) {
          rmSync(this.snaps.get(snap) as string, { recursive: true, force: true });
          this.snaps.delete(snap);
        }
      }
      for (const ds of [...this.datasets.keys()]) {
        if (ds.startsWith(`${name}/`)) {
          rmSync(this.datasets.get(ds) as string, { recursive: true, force: true });
          this.datasets.delete(ds);
          this.mounts.delete(ds);
        }
      }
    }
  }

  async listSnapshots(dataset: string): Promise<string[]> {
    return [...this.snaps.keys()]
      .filter((s) => s.startsWith(`${dataset}@`))
      .sort();
  }

  async exists(name: string): Promise<boolean> {
    return name.includes("@") ? this.snaps.has(name) : this.datasets.has(name);
  }

  async mountpoint(name: string): Promise<string> {
    const mp = this.mounts.get(name);
    if (mp === undefined) throw new Error(`dataset ${name} does not exist`);
    return mp;
  }

  async setMountpoint(name: string, mountpoint: string): Promise<void> {
    if (!this.datasets.has(name)) throw new Error(`dataset ${name} does not exist`);
    this.mounts.set(name, mountpoint);
  }

  async mount(name: string): Promise<void> {
    mkdirSync(await this.mountpoint(name), { recursive: true });
  }

  async unmount(name: string): Promise<void> {
    // Fake datasets stay in place; destroy() removes them. No-op so
    // delete flows can unmount-before-destroy unconditionally.
    void name;
  }

  async diff(fromSnap: string, to: string): Promise<ZfsDiffEntry[]> {
    const fromPath = this.snaps.get(fromSnap);
    if (fromPath === undefined) throw new Error(`snapshot ${fromSnap} does not exist`);
    const toPath = to.includes("@")
      ? this.snaps.get(to)
      : this.datasets.get(to.split("@")[0] as string);
    if (toPath === undefined) throw new Error(`diff target ${to} does not exist`);

    const fromTree = new Map<string, TreeEntry>();
    const toTree = new Map<string, TreeEntry>();
    if (existsSync(fromPath)) collectTree(fromPath, fromPath, fromTree);
    if (existsSync(toPath)) collectTree(toPath, toPath, toTree);

    const entries: ZfsDiffEntry[] = [];
    const paths = [...new Set([...fromTree.keys(), ...toTree.keys()])].sort();
    for (const path of paths) {
      const before = fromTree.get(path);
      const after = toTree.get(path);
      if (before === undefined && after !== undefined) {
        entries.push({ change: "+", type: after.type, path });
      } else if (before !== undefined && after === undefined) {
        entries.push({ change: "-", type: before.type, path });
      } else if (before !== undefined && after !== undefined) {
        const differ =
          before.type !== after.type ||
          before.content !== after.content ||
          before.target !== after.target ||
          before.mode !== after.mode;
        if (differ) entries.push({ change: "M", type: after.type, path });
      }
    }
    return entries;
  }
}
