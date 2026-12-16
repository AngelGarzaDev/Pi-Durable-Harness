import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readJsonFile, writeFileAtomic, writeJsonAtomic } from "../src/lib/json-file.ts";

function tempDir(): string {
	return mkdtempSync(join(tmpdir(), "pdw-json-file-"));
}

test("readJsonFile reports missing, corrupt and valid files without throwing", () => {
	const dir = tempDir();
	assert.deepEqual(readJsonFile(join(dir, "missing.json")), { status: "missing" });
	const corrupt = join(dir, "corrupt.json");
	writeFileSync(corrupt, "{not json");
	const bad = readJsonFile(corrupt);
	assert.equal(bad.status, "corrupt");
	if (bad.status === "corrupt") assert.ok(bad.error instanceof Error, "a parse failure carries its error");
	const valid = join(dir, "valid.json");
	writeFileSync(valid, JSON.stringify({ a: [1, 2] }));
	assert.deepEqual(readJsonFile(valid), { status: "ok", value: { a: [1, 2] } });
});

test("readJsonFile reports a non-ENOENT read error as corrupt, not missing", () => {
	const dir = tempDir();
	const result = readJsonFile(dir); // Reading a directory fails with EISDIR.
	assert.equal(result.status, "corrupt");
});

test("writeJsonAtomic defaults match the old writers: pretty JSON, no trailing newline, no tmp left", () => {
	const dir = tempDir();
	const path = join(dir, "data.json");
	writeJsonAtomic(path, { b: 1, a: "x" });
	const content = readFileSync(path, "utf8");
	assert.equal(content, JSON.stringify({ b: 1, a: "x" }, null, 2));
	assert.equal(content.endsWith("\n"), false);
	assert.equal(existsSync(`${path}.tmp`), false, "no .tmp left after success");
	assert.deepEqual(readJsonFile(path), { status: "ok", value: { b: 1, a: "x" } });
});

test("writeJsonAtomic with mode, newline and mkdir creates a nested missing dir with mode 600", () => {
	const dir = tempDir();
	const path = join(dir, "a", "b", "data.json");
	writeJsonAtomic(path, { secret: true }, { mode: 0o600, newline: true, mkdir: true });
	const content = readFileSync(path, "utf8");
	assert.equal(content, JSON.stringify({ secret: true }, null, 2) + "\n");
	assert.equal(statSync(path).mode & 0o777, 0o600);
	assert.equal(existsSync(`${path}.tmp`), false, "no .tmp left after success");
});

test("writeJsonAtomic with mkdir:false (the default) into a missing dir throws", () => {
	const dir = tempDir();
	assert.throws(() => writeJsonAtomic(join(dir, "nope", "data.json"), {}, { mkdir: false }));
	assert.throws(() => writeJsonAtomic(join(dir, "nope", "data.json"), {}));
});

test("writeJsonAtomic overwriting replaces the old content", () => {
	const dir = tempDir();
	const path = join(dir, "data.json");
	writeJsonAtomic(path, { old: 1 });
	writeJsonAtomic(path, { fresh: 2 });
	assert.equal(readFileSync(path, "utf8"), JSON.stringify({ fresh: 2 }, null, 2));
});

test("writeJsonAtomic corrects a stale tmp left at the wrong mode (crashed-write leftover)", () => {
	const dir = tempDir();
	const path = join(dir, "data.json");
	writeFileSync(`${path}.tmp`, "stale", { mode: 0o644 });
	writeJsonAtomic(path, { fresh: true }, { mode: 0o600 });
	assert.equal(statSync(path).mode & 0o777, 0o600, "stale 644 tmp must not leak its mode into the renamed file");
	assert.equal(existsSync(`${path}.tmp`), false);
});

test("writeFileAtomic writes raw data to the tmp path, chmods when given a mode, and renames", () => {
	const dir = tempDir();
	const path = join(dir, "raw.txt");
	const tmp = join(dir, "raw.custom-tmp");
	writeFileAtomic(path, new Uint8Array([104, 105]), { tmp, mode: 0o600 });
	assert.equal(readFileSync(path, "utf8"), "hi");
	assert.equal(statSync(path).mode & 0o777, 0o600);
	assert.equal(existsSync(tmp), false, "custom tmp is consumed by the rename");
	assert.equal(existsSync(`${path}.tmp`), false, "default tmp was not used");
});
