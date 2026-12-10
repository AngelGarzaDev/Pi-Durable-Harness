import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { blobPath, getBlob, hasBlob, putBlob, sha256Hex } from "../src/core/blobs.js";
import { initStore, openStoreDatabase } from "../src/core/db.js";
import { AvcError } from "../src/core/errors.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const EMPTY_SHA256 = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
// sha256("abc"), the FIPS 180-4 example vector.
const ABC_SHA256 = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";

let store: string;

beforeAll(() => {
  execFileSync("npm", ["run", "build"], { cwd: root, stdio: "pipe" });
}, 120_000);

beforeEach(() => {
  store = mkdtempSync(join(tmpdir(), "avc-blob-test-"));
  initStore(store);
});

afterEach(() => {
  rmSync(store, { recursive: true, force: true });
});

function blobRowCount(): number {
  const db = openStoreDatabase(store);
  try {
    const row = db.prepare("SELECT COUNT(*) AS n FROM blobs").get() as { n: number };
    return Number(row.n);
  } finally {
    db.close();
  }
}

function blobFiles(): string[] {
  const blobsDir = join(store, "blobs");
  const found: string[] = [];
  for (const prefix of readdirSync(blobsDir)) {
    for (const rest of readdirSync(join(blobsDir, prefix))) {
      found.push(join(prefix, rest));
    }
  }
  return found.sort();
}

describe("blob store (T1.3)", () => {
  it("hash of a fixture equals the known sha256", () => {
    expect(sha256Hex(Buffer.from("abc"))).toBe(ABC_SHA256);
    const hash = putBlob(store, Buffer.from("abc"));
    expect(hash).toBe(ABC_SHA256);
    expect(blobPath(store, hash)).toBe(join(store, "blobs", "ba", ABC_SHA256.slice(2)));
  });

  it("empty content hashes to the well-known empty sha256", () => {
    expect(putBlob(store, Buffer.alloc(0))).toBe(EMPTY_SHA256);
  });

  it("putting the same bytes twice leaves one file and one row", () => {
    const bytes = Buffer.from("same bytes, twice");
    putBlob(store, bytes);
    putBlob(store, bytes);
    expect(blobFiles()).toHaveLength(1);
    expect(blobRowCount()).toBe(1);
  });

  it("blob files are mode 0444", () => {
    const hash = putBlob(store, Buffer.from("immutable"));
    expect(statSync(blobPath(store, hash)).mode & 0o777).toBe(0o444);
  });

  it("getBlob round-trips and hasBlob agrees", () => {
    const bytes = Buffer.from([0, 1, 2, 250, 251, 252]);
    const hash = putBlob(store, bytes);
    expect(hasBlob(store, hash)).toBe(true);
    expect(getBlob(store, hash).equals(bytes)).toBe(true);
    expect(hasBlob(store, "f".repeat(64))).toBe(false);
  });

  it("malformed hashes are rejected on read", () => {
    for (const bad of ["", "xyz", "AB".repeat(32), "a".repeat(63), "a".repeat(65), "../etc/passwd"]) {
      try {
        getBlob(store, bad);
        expect.unreachable(`${JSON.stringify(bad)} should throw`);
      } catch (err) {
        expect(err).toBeInstanceOf(AvcError);
        expect((err as AvcError).exitCode).toBe(1); // usage
      }
      expect(() => blobPath(store, bad)).toThrow(AvcError);
    }
  });

  it("a well-formed but absent hash is not_found (exit 2)", () => {
    try {
      getBlob(store, "e".repeat(64));
      expect.unreachable("should throw");
    } catch (err) {
      expect(err).toBeInstanceOf(AvcError);
      expect((err as AvcError).exitCode).toBe(2);
      expect((err as AvcError).code).toBe("blob_not_found");
    }
  });

  it("corrupt blob contents are detected", () => {
    const hash = putBlob(store, Buffer.from("good bytes"));
    const path = blobPath(store, hash);
    chmodSync(path, 0o644);
    writeFileSync(path, "tampered");
    expect(() => getBlob(store, hash)).toThrow(/blob corrupt/);
  });

  it("two processes putting the same 5 MB content both succeed, one file remains", () => {
    const moduleUrl = pathToFileURL(join(root, "dist", "core", "blobs.js")).href;
    const script =
      `import { putBlob } from ${JSON.stringify(moduleUrl)};\n` +
      `putBlob(${JSON.stringify(store)}, Buffer.alloc(5 * 1024 * 1024, 7));\n`;
    const runs = [spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8" }),
      spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8" })];
    for (const r of runs) {
      expect(r.status, r.stderr).toBe(0);
    }
    expect(blobFiles()).toHaveLength(1);
    expect(blobRowCount()).toBe(1);
    const hash = sha256Hex(Buffer.alloc(5 * 1024 * 1024, 7));
    expect(getBlob(store, hash).byteLength).toBe(5 * 1024 * 1024);
  });
});
