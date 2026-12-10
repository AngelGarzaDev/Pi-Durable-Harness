/**
 * Content-addressed blob store (docs/AGENT-VCS.md, Data model / T1.3).
 *
 * A blob's name is the SHA-256 of its raw bytes, stored uncompressed at
 * `blobs/<first 2 hex>/<rest 62 hex>` with mode 0444. Writes go to tmp/,
 * are fsynced, then renamed into place — if the target already exists the
 * temp file is deleted instead, which makes concurrent writes of the same
 * content safe. A `blobs` row is inserted (OR IGNORE) after the file is in
 * place, per the rule "a blob file is written before any row mentions it".
 * Blobs are never modified or deleted by avc code.
 */
import { createHash, randomBytes } from "node:crypto";
import {
  chmodSync,
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";
import { openStoreDatabase } from "./db.js";
import { internalError, notFoundError, usageError } from "./errors.js";

const HASH_RE = /^[0-9a-f]{64}$/;

export function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** Reject anything that is not exactly 64 lowercase hex chars. */
export function assertValidHash(hash: string): void {
  if (!HASH_RE.test(hash)) {
    throw usageError(`malformed blob hash ${JSON.stringify(hash)} (want 64 lowercase hex chars)`);
  }
}

/** `$AVC_STORE/blobs/ab/cdef...` for a validated hash. */
export function blobPath(storeDir: string, hash: string): string {
  assertValidHash(hash);
  return join(storeDir, "blobs", hash.slice(0, 2), hash.slice(2));
}

export function hasBlob(storeDir: string, hash: string): boolean {
  return existsSync(blobPath(storeDir, hash));
}

function insertBlobRow(storeDir: string, hash: string, size: number): void {
  const db = openStoreDatabase(storeDir);
  try {
    db.prepare("INSERT OR IGNORE INTO blobs (hash, size, created_at) VALUES (?, ?, ?)").run(
      hash,
      size,
      new Date().toISOString(),
    );
  } finally {
    db.close();
  }
}

/**
 * Store bytes as a blob and return their hash. Idempotent: storing the
 * same bytes twice leaves one file and one row.
 */
export function putBlob(storeDir: string, bytes: Uint8Array): string {
  const hash = sha256Hex(bytes);
  const target = blobPath(storeDir, hash);

  if (existsSync(target)) {
    insertBlobRow(storeDir, hash, bytes.byteLength);
    return hash;
  }

  const prefixDir = join(storeDir, "blobs", hash.slice(0, 2));
  const tmpDir = join(storeDir, "tmp");
  mkdirSync(prefixDir, { recursive: true });
  mkdirSync(tmpDir, { recursive: true });

  const tmpPath = join(tmpDir, `${hash}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`);
  const fd = openSync(tmpPath, "w");
  try {
    writeSync(fd, bytes);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  // Publish read-only so the file is immutable from the moment it lands.
  chmodSync(tmpPath, 0o444);

  try {
    renameSync(tmpPath, target);
  } catch (err) {
    // A concurrent writer may have published first; rename over an
    // identical-content blob is harmless, anything else is real trouble.
    if (!existsSync(target)) throw err;
    rmSync(tmpPath, { force: true });
  }

  insertBlobRow(storeDir, hash, bytes.byteLength);
  return hash;
}

/** Read a blob, verifying its contents still hash to its name. */
export function getBlob(storeDir: string, hash: string): Buffer {
  const path = blobPath(storeDir, hash); // validates the hash
  let bytes: Buffer;
  try {
    bytes = readFileSync(path);
  } catch {
    throw notFoundError(`blob not found: ${hash}`, "blob_not_found");
  }
  const actual = sha256Hex(bytes);
  if (actual !== hash) {
    throw internalError(`blob corrupt: ${hash} hashes to ${actual}`);
  }
  return bytes;
}
