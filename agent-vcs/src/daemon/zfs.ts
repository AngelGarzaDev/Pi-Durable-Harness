/**
 * ZFS command wrapper (docs/AGENT-VCS.md T2.1).
 *
 * Every operation runs `execFile('zfs', [...])` (never a shell). Safety
 * rule: every dataset name — and the part of a snapshot name before `@`
 * — must equal AVC_ZFS_PARENT or start with `<parent>/`. Anything else
 * is refused before any command runs, so a bug or hostile input can
 * never touch a dataset outside the avc parent.
 *
 * `diff` runs `zfs diff -FH <from> <to>`, decodes `\0ooo` octal escapes
 * in paths, keeps only regular files (`F`) and symlinks (`@`), and
 * returns paths relative to the dataset mountpoint.
 */
import { execFile } from "node:child_process";
import { realpathSync } from "node:fs";
import { internalError, usageError } from "../core/errors.js";

export type ZfsExec = (args: string[]) => Promise<{ stdout: string; stderr: string }>;

export interface ZfsDiffEntry {
  change: string;
  type: string;
  path: string;
  newPath?: string;
}

/** Default executor: execFile('zfs', args), no shell. */
export function defaultZfsExec(bin: string): ZfsExec {
  return (args) =>
    new Promise((resolve, reject) => {
      execFile(bin, args, { maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
        if (err) {
          const wrapped = new Error(stderr?.trim() || err.message) as Error & {
            stdout?: string;
            stderr?: string;
          };
          wrapped.stdout = stdout;
          wrapped.stderr = stderr;
          reject(wrapped);
          return;
        }
        resolve({ stdout, stderr });
      });
    });
}

/**
 * Decode zfs octal escapes (`\0ooo`, five chars) byte-wise, then read
 * the result as UTF-8 (filenames are escaped byte by byte).
 */
export function decodeOctalEscapes(text: string): string {
  const bytes: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const ch = text[i] as string;
    if (
      ch === "\\" &&
      text[i + 1] === "0" &&
      /^[0-7]{3}$/.test(text.slice(i + 2, i + 5))
    ) {
      bytes.push(parseInt(text.slice(i + 2, i + 5), 8));
      i += 4;
      continue;
    }
    for (const b of Buffer.from(ch, "utf8")) bytes.push(b);
  }
  return Buffer.from(bytes).toString("utf8");
}

/**
 * Parse `zfs diff -FH` output: `<change>\t<type>\t<path>[\t<newpath>]`.
 * Only `F` (regular file) and `@` (symlink) entries survive; paths are
 * made relative to `mountpoint` when they sit under it.
 */
export function parseZfsDiff(output: string, mountpoint: string): ZfsDiffEntry[] {
  const entries: ZfsDiffEntry[] = [];
  // `zfs diff` prints canonical paths (symlinks in the mountpoint
  // resolved, e.g. /mnt/... -> /var/mnt/... on htpc), while
  // `zfs get mountpoint` returns the configured path. Strip either
  // prefix: the configured one and its realpath when it has one.
  const prefixes: string[] = [];
  if (mountpoint !== "") {
    prefixes.push(mountpoint);
    try {
      const canonical = realpathSync(mountpoint);
      if (canonical !== mountpoint) prefixes.push(canonical);
    } catch {
      // Mountpoint does not exist locally (fake tests): raw prefix only.
    }
  }
  const relative = (p: string): string => {
    const decoded = decodeOctalEscapes(p);
    for (const prefix of prefixes) {
      if (decoded.startsWith(`${prefix}/`)) return decoded.slice(prefix.length + 1);
    }
    return decoded;
  };
  for (const line of output.split("\n")) {
    if (line === "") continue;
    const fields = line.split("\t");
    const [change, type, path, newPath] = fields as [string, string, string, string?];
    if (type !== "F" && type !== "@") continue;
    const entry: ZfsDiffEntry = { change, type, path: relative(path) };
    if (newPath !== undefined) entry.newPath = relative(newPath);
    entries.push(entry);
  }
  return entries;
}

export class Zfs {
  readonly parent: string;
  private readonly exec: ZfsExec;
  private readonly mountExec: ZfsExec;
  private readonly bin: string;

  constructor(
    parent: string,
    opts: { bin?: string; mountBin?: string | null; exec?: ZfsExec } = {},
  ) {
    this.parent = parent.replace(/\/+$/, "");
    this.bin = opts.bin ?? "zfs";
    this.exec = opts.exec ?? defaultZfsExec(this.bin);
    // Mount/unmount may route through a narrow helper (AVC_ZFS_MOUNT_BIN)
    // when avcd is unprivileged: Linux does not delegate mounting into
    // the host namespace, but every other operation is delegated ioctl.
    const mountBin = opts.mountBin ? opts.mountBin : null;
    this.mountExec = opts.exec ?? defaultZfsExec(mountBin ?? this.bin);
  }

  /** Refuse any dataset/snapshot name outside the parent (pre-exec). */
  assertWithinParent(name: string): void {
    const base = name.split("@")[0] as string;
    if (base !== this.parent && !base.startsWith(`${this.parent}/`)) {
      throw usageError(
        `refusing zfs name outside AVC_ZFS_PARENT ${JSON.stringify(this.parent)}: ${JSON.stringify(name)}`,
      );
    }
  }

  private async run(args: string[]): Promise<{ stdout: string; stderr: string }> {
    try {
      return await this.exec(args);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      throw internalError(`zfs ${args.join(" ")} failed: ${message}`);
    }
  }

  /** Like run(), but through the mount helper binary (mount/unmount only). */
  private async runMount(args: string[]): Promise<{ stdout: string; stderr: string }> {
    try {
      return await this.mountExec(args);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      throw internalError(`zfs ${args.join(" ")} failed: ${message}`);
    }
  }

  /** `zfs create [-o k=v]... <name>` */
  async create(name: string, props: Record<string, string> = {}): Promise<void> {
    this.assertWithinParent(name);
    const args: string[] = ["create"];
    for (const [key, value] of Object.entries(props)) args.push("-o", `${key}=${value}`);
    args.push(name);
    await this.run(args);
  }

  /** `zfs snapshot <dataset@snap>` */
  async snapshot(name: string): Promise<void> {
    this.assertWithinParent(name);
    await this.run(["snapshot", name]);
  }

  /** `zfs clone -o mountpoint=<mp> <snap> <name>` */
  async clone(snap: string, name: string, mountpoint: string): Promise<void> {
    this.assertWithinParent(snap);
    this.assertWithinParent(name);
    await this.run(["clone", "-o", `mountpoint=${mountpoint}`, snap, name]);
  }

  /** `zfs destroy [-r] <name>` */
  async destroy(name: string, opts: { recursive?: boolean } = {}): Promise<void> {
    this.assertWithinParent(name);
    await this.run(opts.recursive ? ["destroy", "-r", name] : ["destroy", name]);
  }

  /** `zfs list -H -r -o name <prefix>` — dataset (and descendant) names. */
  async list(prefix: string): Promise<string[]> {
    this.assertWithinParent(prefix);
    const { stdout } = await this.run(["list", "-H", "-r", "-o", "name", prefix]);
    return stdout.split("\n").map((l) => l.trim()).filter((l) => l !== "");
  }

  /** Snapshot names (`dataset@snap`) under a dataset, recursive. */
  async listSnapshots(dataset: string): Promise<string[]> {
    this.assertWithinParent(dataset);
    const { stdout } = await this.run([
      "list", "-H", "-r", "-t", "snapshot", "-o", "name", dataset,
    ]);
    return stdout.split("\n").map((l) => l.trim()).filter((l) => l !== "");
  }

  /** True when `zfs list` finds the name. */
  async exists(name: string): Promise<boolean> {
    this.assertWithinParent(name);
    try {
      await this.exec(["list", "-H", "-o", "name", name]);
      return true;
    } catch {
      return false;
    }
  }

  /** `zfs get -H -o value mountpoint <name>` */
  async mountpoint(name: string): Promise<string> {
    this.assertWithinParent(name);
    const { stdout } = await this.run(["get", "-H", "-o", "value", "mountpoint", name]);
    return stdout.trim();
  }

  /** `zfs set mountpoint=<mp> <name>` */
  async setMountpoint(name: string, mountpoint: string): Promise<void> {
    this.assertWithinParent(name);
    await this.run(["set", `mountpoint=${mountpoint}`, name]);
  }

  /**
   * `zfs mount <name>` — idempotent: an already-mounted dataset is a
   * no-op. Real `zfs clone -o mountpoint=…` mounts the clone, so the
   * explicit mount after clone in ops must not fail with
   * "filesystem already mounted" (found by the htpc host smoke). The
   * mount itself routes through mountBin when configured
   * (AVC_ZFS_MOUNT_BIN); the `mounted` probe stays on the plain bin.
   */
  async mount(name: string): Promise<void> {
    this.assertWithinParent(name);
    const { stdout } = await this.run(["get", "-H", "-o", "value", "mounted", name]);
    if (stdout.trim() === "yes") return;
    await this.runMount(["mount", name]);
  }

  /**
   * `zfs unmount <name>` — idempotent mirror of mount(). Ops call it
   * before destroy so a delegated destroy never unmounts itself.
   */
  async unmount(name: string): Promise<void> {
    this.assertWithinParent(name);
    const { stdout } = await this.run(["get", "-H", "-o", "value", "mounted", name]);
    if (stdout.trim() !== "yes") return;
    await this.runMount(["unmount", name]);
  }

  /**
   * `zfs diff -FH <fromSnap> <to>` parsed to mountpoint-relative paths.
   * `<to>` may be another snapshot or the live dataset.
   */
  async diff(fromSnap: string, to: string): Promise<ZfsDiffEntry[]> {
    this.assertWithinParent(fromSnap);
    this.assertWithinParent(to);
    const mp = await this.mountpoint(fromSnap.split("@")[0] as string);
    const { stdout } = await this.run(["diff", "-FH", fromSnap, to]);
    return parseZfsDiff(stdout, mp);
  }
}
