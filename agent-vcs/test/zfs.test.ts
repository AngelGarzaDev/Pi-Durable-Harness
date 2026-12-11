import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Zfs, decodeOctalEscapes, parseZfsDiff } from "../src/daemon/zfs.js";

let dir: string;
let fakeBin: string;
let logFile: string;
let fixtureFile: string;

const PARENT = "faststore/avc";

function loggedArgv(): string[][] {
  if (!existsSync(logFile)) return [];
  return readFileSync(logFile, "utf8")
    .split("\n")
    .filter((l) => l !== "")
    .map((l) => JSON.parse(l) as string[]);
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "avc-fake-zfs-"));
  logFile = join(dir, "argv.log");
  fixtureFile = join(dir, "diff-fixture.txt");
  fakeBin = join(dir, "zfs");
  // Fake zfs: record argv (one JSON array per line), answer from env files.
  writeFileSync(
    fakeBin,
    `#!/usr/bin/env node
const fs = require("fs");
fs.appendFileSync(process.env.FAKE_ZFS_LOG, JSON.stringify(process.argv.slice(2)) + "\\n");
const args = process.argv.slice(2);
if (args[0] === "diff") {
  process.stdout.write(fs.readFileSync(process.env.FAKE_ZFS_FIXTURE, "utf8"));
} else if (args[0] === "get" && args.includes("mounted")) {
  process.stdout.write(process.env.FAKE_ZFS_MOUNTED ?? "no");
} else if (args[0] === "get") {
  process.stdout.write(process.env.FAKE_ZFS_MOUNTPOINT + "\\n");
} else if (args[0] === "list") {
  const name = args[args.length - 1];
  if (name.includes("missing")) process.exit(1);
  process.stdout.write(name + "\\n");
}
`,
  );
  chmodSync(fakeBin, 0o755);
  process.env.FAKE_ZFS_LOG = logFile;
  process.env.FAKE_ZFS_FIXTURE = fixtureFile;
  process.env.FAKE_ZFS_MOUNTPOINT = "/mnt/faststore/avc/main";
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function zfs(): Zfs {
  return new Zfs(PARENT, { bin: fakeBin });
}

describe("Zfs wrapper (T2.1)", () => {
  it("runs the exact argv for create/snapshot/clone/destroy/list", async () => {
    const z = zfs();
    await z.create(`${PARENT}/store`, { compression: "zstd", dedup: "off", atime: "off" });
    await z.snapshot(`${PARENT}/main@s7`);
    await z.clone(`${PARENT}/main@s7`, `${PARENT}/ws/one`, "/mnt/ws/one");
    await z.destroy(`${PARENT}/ws/one`, { recursive: true });
    await z.destroy(`${PARENT}/ws/two`);
    await z.list(`${PARENT}/ws`);
    await z.mountpoint(`${PARENT}/main`);
    await z.setMountpoint(`${PARENT}/ws/three`, "/mnt/ws/three");
    await z.mount(`${PARENT}/ws/three`);

    expect(loggedArgv()).toEqual([
      ["create", "-o", "compression=zstd", "-o", "dedup=off", "-o", "atime=off", `${PARENT}/store`],
      ["snapshot", `${PARENT}/main@s7`],
      ["clone", "-o", "mountpoint=/mnt/ws/one", `${PARENT}/main@s7`, `${PARENT}/ws/one`],
      ["destroy", "-r", `${PARENT}/ws/one`],
      ["destroy", `${PARENT}/ws/two`],
      ["list", "-H", "-r", "-o", "name", `${PARENT}/ws`],
      ["get", "-H", "-o", "value", "mountpoint", `${PARENT}/main`],
      ["set", "mountpoint=/mnt/ws/three", `${PARENT}/ws/three`],
      ["get", "-H", "-o", "value", "mounted", `${PARENT}/ws/three`],
      ["mount", `${PARENT}/ws/three`],
    ]);
  });

  it("mount() is a no-op when the dataset is already mounted", async () => {
    // Regression (htpc host smoke): `zfs clone -o mountpoint=…` mounts
    // the clone, so the explicit mount after clone must not re-run.
    process.env.FAKE_ZFS_MOUNTED = "yes";
    try {
      await zfs().mount(`${PARENT}/ws/one`);
    } finally {
      delete process.env.FAKE_ZFS_MOUNTED;
    }
    expect(loggedArgv()).toEqual([
      ["get", "-H", "-o", "value", "mounted", `${PARENT}/ws/one`],
    ]);
  });

  it("mount()/unmount() route through mountBin, probes stay on bin", async () => {
    const mountBin = join(dir, "zfs-mount-helper");
    writeFileSync(
      mountBin,
      `#!/usr/bin/env node
const fs = require("fs");
fs.appendFileSync(process.env.FAKE_ZFS_LOG, JSON.stringify(["@mountbin", ...process.argv.slice(2)]) + "\\n");
`,
    );
    chmodSync(mountBin, 0o755);
    const z = new Zfs(PARENT, { bin: fakeBin, mountBin });
    await z.mount(`${PARENT}/ws/one`);
    process.env.FAKE_ZFS_MOUNTED = "yes";
    try {
      await z.unmount(`${PARENT}/ws/one`);
    } finally {
      delete process.env.FAKE_ZFS_MOUNTED;
    }
    expect(loggedArgv()).toEqual([
      ["get", "-H", "-o", "value", "mounted", `${PARENT}/ws/one`],
      ["@mountbin", "mount", `${PARENT}/ws/one`],
      ["get", "-H", "-o", "value", "mounted", `${PARENT}/ws/one`],
      ["@mountbin", "unmount", `${PARENT}/ws/one`],
    ]);
  });

  it("exists() reflects the fake list result", async () => {
    const z = zfs();
    await expect(z.exists(`${PARENT}/main`)).resolves.toBe(true);
    await expect(z.exists(`${PARENT}/missing`)).resolves.toBe(false);
  });

  it("names outside the parent are refused before any command runs", async () => {
    const z = zfs();
    await expect(z.create("faststore/other")).rejects.toThrow(/outside AVC_ZFS_PARENT/);
    await expect(z.create(`${PARENT}-evil/x`)).rejects.toThrow(/outside AVC_ZFS_PARENT/);
    await expect(z.snapshot("tank/avc/main@s1")).rejects.toThrow(/outside AVC_ZFS_PARENT/);
    await expect(z.clone(`${PARENT}/main@s1`, "tank/ws/one", "/mnt/one")).rejects.toThrow(
      /outside AVC_ZFS_PARENT/,
    );
    await expect(z.clone("tank/main@s1", `${PARENT}/ws/one`, "/mnt/one")).rejects.toThrow(
      /outside AVC_ZFS_PARENT/,
    );
    await expect(z.destroy("faststore/avc2/ws")).rejects.toThrow(/outside AVC_ZFS_PARENT/);
    await expect(z.diff(`${PARENT}/main@s1`, "tank/ws/one")).rejects.toThrow(
      /outside AVC_ZFS_PARENT/,
    );
    expect(loggedArgv()).toEqual([]); // nothing executed at all

    // The parent itself and children are allowed.
    await z.create(PARENT, {});
    await z.snapshot(`${PARENT}@s0`);
    expect(loggedArgv()).toHaveLength(2);
  });

  it("diff runs zfs diff -FH and returns mountpoint-relative parsed paths", async () => {
    writeFileSync(
      fixtureFile,
      [
        "+\tF\t/mnt/faststore/avc/main/sp ace.txt",
        "M\tF\t/mnt/faststore/avc/main/with\\0011tab.txt",
        "R\tF\t/mnt/faststore/avc/main/old name.txt\t/mnt/faststore/avc/main/new name.txt",
        "-\t@\t/mnt/faststore/avc/main/link",
        "+\tD\t/mnt/faststore/avc/main/somedir",
        "M\t@\t/mnt/faststore/avc/main/link2",
        "",
      ].join("\n"),
    );
    const entries = await zfs().diff(`${PARENT}/main@s1`, `${PARENT}/main@s2`);
    expect(loggedArgv()).toEqual([
      ["get", "-H", "-o", "value", "mountpoint", `${PARENT}/main`],
      ["diff", "-FH", `${PARENT}/main@s1`, `${PARENT}/main@s2`],
    ]);
    expect(entries).toEqual([
      { change: "+", type: "F", path: "sp ace.txt" },
      { change: "M", type: "F", path: "with\ttab.txt" },
      { change: "R", type: "F", path: "old name.txt", newPath: "new name.txt" },
      { change: "-", type: "@", path: "link" },
      { change: "M", type: "@", path: "link2" },
    ]);
  });
});

describe("parseZfsDiff / decodeOctalEscapes (T2.1)", () => {
  it("decodes octal escapes byte-wise (tab, space, backslash)", () => {
    expect(decodeOctalEscapes("a\\0011b")).toBe("a\tb");
    expect(decodeOctalEscapes("a\\0040b")).toBe("a b");
    expect(decodeOctalEscapes("a\\0134b")).toBe("a\\b");
    expect(decodeOctalEscapes("plain/name.txt")).toBe("plain/name.txt");
    // A lone backslash not followed by 0ooo is left alone.
    expect(decodeOctalEscapes("a\\nb")).toBe("a\\nb");
  });

  it("keeps only F and @, strips the mountpoint, handles renames", () => {
    const out = [
      "+\tF\t/ds/dir/file with spaces.txt",
      "R\tF\t/ds/before.txt\t/ds/after.txt",
      "+\tD\t/ds/newdir",
      "-\tF\t/ds/gone.txt",
      "",
    ].join("\n");
    expect(parseZfsDiff(out, "/ds")).toEqual([
      { change: "+", type: "F", path: "dir/file with spaces.txt" },
      { change: "R", type: "F", path: "before.txt", newPath: "after.txt" },
      { change: "-", type: "F", path: "gone.txt" },
    ]);
    // Paths outside the mountpoint are returned decoded but untouched.
    expect(parseZfsDiff("+\tF\t/elsewhere/x\n", "/ds")).toEqual([
      { change: "+", type: "F", path: "/elsewhere/x" },
    ]);
  });

  it("strips the canonical (realpath) mountpoint when the configured path is a symlink", () => {
    // Regression (htpc probe): mountpoint configured as /mnt/... while
    // `zfs diff -FH` prints canonical /var/mnt/... paths. Entries must
    // still come back mountpoint-relative.
    const realDir = join(dir, "real-mp");
    mkdirSync(realDir);
    const linkMp = join(dir, "link-mp");
    symlinkSync(realDir, linkMp, "dir");
    const canonical = realpathSync(linkMp);
    const out = [
      `+\tF\t${canonical}/hello.txt`,
      `R\tF\t${canonical}/old.txt\t${canonical}/new.txt`,
      "",
    ].join("\n");
    expect(parseZfsDiff(out, linkMp)).toEqual([
      { change: "+", type: "F", path: "hello.txt" },
      { change: "R", type: "F", path: "old.txt", newPath: "new.txt" },
    ]);
  });
});

// Integration: only with a real zfs and AVC_ZFS_IT=1 (scratch dataset).
const itIT = process.env.AVC_ZFS_IT === "1" ? it : it.skip;
describe("Zfs integration (AVC_ZFS_IT=1 only)", () => {
  itIT("clone/snapshot/diff/destroy on a clone-seeded scratch dataset", async () => {
    const parent = process.env.AVC_ZFS_PARENT ?? "";
    if (parent === "") throw new Error("AVC_ZFS_PARENT required for integration test");
    // Clone-seeded scratch (AGENT-VCS amendment 7): a fresh `zfs create`
    // mountpoint root is root-owned, so a non-root test user (piagent via
    // the sudo-zfs wrapper in AVC_ZFS_BIN) cannot write into it. A clone
    // of a parent snapshot inherits the parent root's ownership/ACLs.
    const z = new Zfs(parent, { bin: process.env.AVC_ZFS_BIN || "zfs" });
    const seedSnap = `${parent}@itseed${process.pid}`;
    const scratch = `${parent}/it-scratch-${process.pid}`;
    const parentMp = await z.mountpoint(parent);
    await z.snapshot(seedSnap);
    try {
      await z.clone(seedSnap, scratch, join(parentMp, `it-scratch-${process.pid}`));
      expect(await z.exists(scratch)).toBe(true);
      const mp = await z.mountpoint(scratch);
      writeFileSync(join(mp, "hello.txt"), "hello\n");
      await z.snapshot(`${scratch}@s1`);
      writeFileSync(join(mp, "hello.txt"), "changed\n");
      writeFileSync(join(mp, "new.txt"), "new\n");
      const changed = await z.diff(`${scratch}@s1`, scratch);
      expect(changed).toContainEqual({ change: "M", type: "F", path: "hello.txt" });
      expect(changed).toContainEqual({ change: "+", type: "F", path: "new.txt" });
      // Every path must be mountpoint-relative (canonical-mountpoint fix).
      for (const e of changed) {
        expect(e.path.startsWith("/")).toBe(false);
        if (e.newPath !== undefined) expect(e.newPath.startsWith("/")).toBe(false);
      }
    } finally {
      await z.destroy(scratch, { recursive: true });
      await z.destroy(seedSnap);
    }
    expect(await z.exists(scratch)).toBe(false);
  });
});
