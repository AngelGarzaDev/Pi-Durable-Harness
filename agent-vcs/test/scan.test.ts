import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getBlob, sha256Hex } from "../src/core/blobs.js";
import { initStore } from "../src/core/db.js";
import { isSecretBasename, scanTree } from "../src/core/scan.js";

let root: string;
let store: string;

function write(rel: string, content: string): string {
  const abs = join(root, rel);
  mkdirSync(join(abs, ".."), { recursive: true });
  writeFileSync(abs, content);
  return abs;
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "avc-scan-tree-"));
  store = mkdtempSync(join(tmpdir(), "avc-scan-store-"));
  initStore(store);
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  rmSync(store, { recursive: true, force: true });
});

describe("scanTree (T1.4)", () => {
  it("entries are sorted in byte order (B, _, a)", () => {
    write("a", "1");
    write("_", "2");
    write("B", "3");
    const { entries } = scanTree(root);
    expect(entries.map((e) => e.path)).toEqual(["B", "_", "a"]);
    expect(entries[0]?.hash).toBe(sha256Hex(Buffer.from("3")));
  });

  it("executable files get mode 755, regular 644", () => {
    const script = write("run.sh", "#!/bin/sh\n");
    chmodSync(script, 0o755);
    write("plain.txt", "x");
    const { entries } = scanTree(root);
    expect(entries.find((e) => e.path === "run.sh")?.mode).toBe("755");
    expect(entries.find((e) => e.path === "plain.txt")?.mode).toBe("644");
  });

  it("symlinks are stored as target text with mode link, never followed", () => {
    write("real/file.txt", "data");
    symlinkSync("real", join(root, "dirlink"));
    symlinkSync("real/file.txt", join(root, "filelink"));
    const { entries } = scanTree(root, { storeDir: store });
    const dirlink = entries.find((e) => e.path === "dirlink");
    expect(dirlink?.mode).toBe("link");
    expect(dirlink && getBlob(store, dirlink.hash).toString("utf8")).toBe("real");
    expect(entries.some((e) => e.path.startsWith("dirlink/"))).toBe(false);
    const filelink = entries.find((e) => e.path === "filelink");
    expect(filelink?.mode).toBe("link");
    expect(filelink && getBlob(store, filelink.hash).toString("utf8")).toBe("real/file.txt");
  });

  it("skips .git/, .avc/, node_modules/ at any depth", () => {
    write(".git/config", "x");
    write(".avc/state", "x");
    write("node_modules/pkg/index.js", "x");
    write("sub/node_modules/dep.js", "x");
    write("sub/.git/inner", "x");
    write("src/index.ts", "x");
    const { entries } = scanTree(root);
    expect(entries.map((e) => e.path)).toEqual(["src/index.ts"]);
  });

  it("honors .gitignore and .avcignore at every depth", () => {
    write(".gitignore", "ignored.txt\n*.log\n");
    write(".avcignore", "avc-ignored.txt\n");
    write("ignored.txt", "x");
    write("keep.txt", "x");
    write("error.log", "x");
    write("avc-ignored.txt", "x");
    write("sub/.gitignore", "local.txt\n");
    write("sub/local.txt", "x");
    write("sub/other.txt", "x");
    write("local.txt", "root local.txt is kept");
    const { entries } = scanTree(root);
    // The ignore files themselves are ordinary tracked files (git tracks .gitignore).
    expect(entries.map((e) => e.path)).toEqual([
      ".avcignore",
      ".gitignore",
      "keep.txt",
      "local.txt",
      "sub/.gitignore",
      "sub/other.txt",
    ]);
  });

  it("secret files never enter the scan", () => {
    for (const name of [
      ".env",
      ".env.local",
      "cert.pem",
      "server.key",
      "id_rsa",
      "id_rsa.pub",
      "credentials.json",
      "deploy.token",
      ".npmrc",
      ".netrc",
      "id_ed25519",
    ]) {
      write(name, "secret");
    }
    write("src/.env.production", "secret too");
    write("public.txt", "fine");
    const { entries } = scanTree(root, { storeDir: store });
    expect(entries.map((e) => e.path)).toEqual(["public.txt"]);
  });

  it("isSecretBasename covers the widened denylist", () => {
    expect(isSecretBasename(".env")).toBe(true);
    expect(isSecretBasename("credentials.json")).toBe(true);
    expect(isSecretBasename("x.token")).toBe(true);
    expect(isSecretBasename(".npmrc")).toBe(true);
    expect(isSecretBasename("kept.txt")).toBe(false);
    expect(isSecretBasename("identity.txt")).toBe(false);
  });

  it("oversize files are absent, returned, and warned about", () => {
    write("big.bin", "x".repeat(64));
    write("small.txt", "y");
    const warnings: string[] = [];
    const { entries, oversize } = scanTree(root, {
      maxFileBytes: 10,
      onWarning: (m) => warnings.push(m),
    });
    expect(entries.map((e) => e.path)).toEqual(["small.txt"]);
    expect(oversize).toEqual(["big.bin"]);
    expect(warnings.some((w) => w.includes("big.bin"))).toBe(true);
  });

  it("stores blobs only when storeDir is given", () => {
    write("a.txt", "content-a");
    scanTree(root);
    scanTree(root, { storeDir: store });
    const hash = sha256Hex(Buffer.from("content-a"));
    expect(getBlob(store, hash).toString("utf8")).toBe("content-a");
    expect(readFileSync(join(store, "blobs", hash.slice(0, 2), hash.slice(2)), "utf8")).toBe("content-a");
  });

  it("previous size+mtime reuses the hash; a changed mtime re-hashes", () => {
    const file = write("a.txt", "version-1");
    const when = new Date("2026-01-01T00:00:00Z");
    utimesSync(file, when, when);
    const first = scanTree(root).entries[0] as { hash: string; size: number; mtimeMs: number };
    const previous = new Map([["a.txt", first]]);

    // Same size, different bytes, restored mtime -> documented full-scan shortcut.
    writeFileSync(file, "version-2");
    utimesSync(file, when, when);
    const reused = scanTree(root, { previous }).entries[0];
    expect(reused?.hash).toBe(first.hash);

    // New mtime -> real re-hash sees the new bytes.
    const later = new Date("2026-06-01T00:00:00Z");
    utimesSync(file, later, later);
    const rehashed = scanTree(root, { previous }).entries[0];
    expect(rehashed?.hash).toBe(sha256Hex(Buffer.from("version-2")));
  });
});
