// Phase 5 file worker: chat file operations run inside the bubblewrap sandbox worker
// (runner/file-worker.ts via runner/file-worker-client.ts), never in the runner process itself.
// These tests drive the real worker over NDJSON against a temp workspace bind, and skip when
// bwrap cannot run in this environment (same probe pattern as tests/runner-mcp.test.ts). The
// symlink test is the BUG-09 race case: a write through a planted symlink must be refused.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync , utimesSync } from "node:fs";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { callFileWorker, configureFileWorkers, stopAllFileWorkers, type FileWorkerBind } from "../runner/file-worker-client.js";

let BWRAP_OK = false;
try {
	execFileSync("bwrap", ["--version"], { stdio: "ignore", timeout: 5000 });
	execFileSync("bwrap", ["--unshare-user-try", "--ro-bind", "/", "/", "--", "/bin/sh", "-c", "true"], { stdio: "ignore", timeout: 5000 });
	BWRAP_OK = true;
} catch {
	BWRAP_OK = false;
}
const SKIP_SANDBOX = !BWRAP_OK && "bwrap sandbox cannot run in this environment";

function setup(t: { after(fn: () => void): void }) {
	const root = mkdtempSync(join(tmpdir(), "pdw-worker-"));
	configureFileWorkers({ bwrap: "bwrap", root, available: true });
	const bind: FileWorkerBind = { bindDir: root, mount: "/workspace" };
	t.after(async () => {
		await stopAllFileWorkers();
		rmSync(root, { recursive: true, force: true });
	});
	return { root, bind };
}

async function call(bind: FileWorkerBind, method: string, args: unknown[]): Promise<any> {
	return callFileWorker(bind, "call", { method, args });
}

test("worker writes, reads and stats files inside the sandbox bind", { skip: SKIP_SANDBOX }, async (t) => {
	const { root, bind } = setup(t);
	const w = await call(bind, "writeFile", ["/workspace/notes/a.txt", "hello worker"]);
	assert.equal(w.ok, true, JSON.stringify(w));
	assert.equal(readFileSync(join(root, "notes", "a.txt"), "utf8"), "hello worker");
	const r = await call(bind, "readTextFile", ["/workspace/notes/a.txt"]);
	assert.equal(r.ok, true);
	assert.equal(r.value, "hello worker");
	const e = await call(bind, "exists", ["/workspace/notes/a.txt"]);
	assert.equal(e.value, true);
	const info = await call(bind, "fileInfo", ["/workspace/notes/a.txt"]);
	assert.equal(info.value.kind, "file");
	assert.equal(info.value.size, 12);
});

test("worker refuses a write through a symlinked component (BUG-09)", { skip: SKIP_SANDBOX }, async (t) => {
	const { root, bind } = setup(t);
	mkdirSync(root, { recursive: true });
	const outside = mkdtempSync(join(tmpdir(), "pdw-worker-out-"));
	t.after(() => rmSync(outside, { recursive: true, force: true }));
	symlinkSync(outside, join(root, "escape"), "dir");
	const w = await call(bind, "writeFile", ["/workspace/escape/pwned.txt", "x"]);
	assert.equal(w.ok, false, JSON.stringify(w));
	assert.equal(w.error.code, "permission_denied");
	assert.equal(existsSync(join(outside, "pwned.txt")), false);
});

test("worker binary reader reads and scans lines", { skip: SKIP_SANDBOX }, async (t) => {
	const { root, bind } = setup(t);
	mkdirSync(join(root, "docs"), { recursive: true });
	writeFileSync(join(root, "docs", "f.bin"), "line1\nline2\nline3");
	const opened = await callFileWorker(bind, "readerOpen", { path: "/workspace/docs/f.bin", options: undefined });
	assert.equal(opened.ok, true, JSON.stringify(opened));
	const handle = opened.value.handle;
	const read = await callFileWorker(bind, "readerOp", { handle, readerOp: "read", args: [6, 5] });
	assert.equal(read.ok, true);
	assert.deepEqual([...Buffer.from(read.value.$bytes, "base64")], [...Buffer.from("line2")]);
	const scan = await callFileWorker(bind, "readerOp", { handle, readerOp: "scanLines", args: [{ startLine: 1, endLine: 2 }] });
	assert.equal(scan.ok, true);
	assert.equal(scan.value.newlines, 2);
	const closed = await callFileWorker(bind, "readerOp", { handle, readerOp: "close", args: [] });
	assert.equal(closed.ok, true);
});

test("worker upload chunks land as name then name-2 (never overwrites)", { skip: SKIP_SANDBOX }, async (t) => {
	const { root, bind } = setup(t);
	async function upload(text: string) {
		const begin = await callFileWorker(bind, "uploadBegin", { path: "/workspace/inbox/up.txt", tries: 3 });
		assert.equal(begin.status, 200, JSON.stringify(begin));
		await callFileWorker(bind, "uploadChunk", { uploadId: begin.uploadId, dataB64: Buffer.from(text).toString("base64") });
		return callFileWorker(bind, "uploadEnd", { uploadId: begin.uploadId });
	}
	const first = await upload("one");
	assert.equal(first.status, 200);
	assert.equal(first.body.path, "/workspace/inbox/up.txt");
	const second = await upload("two");
	assert.equal(second.body.path, "/workspace/inbox/up-2.txt");
	assert.equal(readFileSync(join(root, "inbox", "up.txt"), "utf8"), "one");
	assert.equal(readFileSync(join(root, "inbox", "up-2.txt"), "utf8"), "two");
});

test("worker commits a staged folder", { skip: SKIP_SANDBOX }, async (t) => {
	const { root, bind } = setup(t);
	const id = "a".repeat(32);
	const staged = join(root, "folder", ".staging", id, "thing");
	mkdirSync(join(staged, "sub"), { recursive: true });
	writeFileSync(join(staged, "sub", "f.txt"), "staged");
	const r = await callFileWorker(bind, "stageCommit", { staging: `/workspace/folder/.staging/${id}/thing`, dir: "/workspace/folder", name: "thing" });
	assert.equal(r.ok, true, JSON.stringify(r));
	assert.equal(readFileSync(join(root, "folder", "thing", "sub", "f.txt"), "utf8"), "staged");
});

test("worker sweep removes stale .upload-* temps but keeps recent ones", { skip: SKIP_SANDBOX }, async (t) => {
	const { root, bind } = setup(t);
	mkdirSync(join(root, "inbox"), { recursive: true });
	const stale = join(root, "inbox", ".upload-0123456789abcdef");
	const fresh = join(root, "inbox", ".upload-fedcba9876543210");
	writeFileSync(stale, "partial");
	writeFileSync(fresh, "partial");
	const past = new Date(Date.now() - 48 * 60 * 60 * 1000);
	utimesSync(stale, past, past);
	const r = await callFileWorker(bind, "sweep", { maxAgeMs: 24 * 60 * 60 * 1000 });
	assert.equal(r.removed >= 1, true, JSON.stringify(r));
	assert.equal(existsSync(stale), false, "stale temp removed");
	assert.equal(existsSync(fresh), true, "recent temp kept");
});

test("worker adopts pdw-chat folders (batch) inside the sandbox", { skip: SKIP_SANDBOX }, async (t) => {
	const { root, bind } = setup(t);
	mkdirSync(join(root, "pdw-chat-7"), { recursive: true });
	writeFileSync(join(root, "pdw-chat-7", "hello.txt"), "hello");
	const r = await callFileWorker(bind, "folderAdoptAll", {});
	assert.equal(r.ok, true, JSON.stringify(r));
	assert.deepEqual(r.moved, ["7"]);
	assert.equal(readFileSync(join(root, "chat-7", "hello.txt"), "utf8"), "hello");
	assert.equal(existsSync(join(root, "pdw-chat-7")), false);
});

test("worker deletes and the client refuses when bwrap is unavailable", { skip: SKIP_SANDBOX }, async (t) => {
	const { root, bind } = setup(t);
	mkdirSync(join(root, "gone"), { recursive: true });
	const del = await callFileWorker(bind, "folderDelete", { folder: "gone" });
	assert.equal(del.ok, true, JSON.stringify(del));
	assert.equal(existsSync(join(root, "gone")), false);
	configureFileWorkers({ bwrap: "bwrap", root, available: false });
	await assert.rejects(callFileWorker(bind, "call", { method: "exists", args: ["/workspace"] }), (e: any) => e?.code === "sandbox_unavailable");
});
