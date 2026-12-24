// Phase 5 file worker: chat file operations run inside the bubblewrap sandbox worker
// (runner/file-worker.ts via runner/file-worker-client.ts), never in the runner process itself.
// These tests drive the real worker over NDJSON against a temp workspace bind, and skip when
// bwrap cannot run in this environment (same probe pattern as tests/runner-mcp.test.ts). The
// symlink test is the BUG-09 race case: a write through a planted symlink must be refused.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { callFileWorker, configureFileWorkers, fileWorkerCallTimeoutMs, fileWorkerMaxReplyBytes, stopAllFileWorkers, FILE_WORKER_DEFAULT_CALL_TIMEOUT_MS, FILE_WORKER_DEFAULT_MAX_REPLY_BYTES, type FileWorkerBind } from "../runner/file-worker-client.js";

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

test("worker adopts private folders in one batch (folderAdoptAll)", { skip: SKIP_SANDBOX }, async (t) => {
	const { root, bind } = setup(t);
	mkdirSync(join(root, "pdw-chat-7"), { recursive: true });
	writeFileSync(join(root, "pdw-chat-7", "hello.txt"), "seven");
	mkdirSync(join(root, "pdw-chat-9"), { recursive: true });
	writeFileSync(join(root, "pdw-chat-9", "hello.txt"), "nine");
	const r = await callFileWorker(bind, "folderAdoptAll", { ids: ["7", "8", "bad", "7", "9"] });
	assert.deepEqual(r.results, [
		{ id: "7", moved: true },
		{ id: "8", moved: false },
		{ id: "9", moved: true },
	], JSON.stringify(r));
	assert.deepEqual(r.failures.map((f: any) => [f.id, f.status]), [["bad", 400]], JSON.stringify(r));
	assert.equal(readFileSync(join(root, "chat-7", "hello.txt"), "utf8"), "seven");
	assert.equal(readFileSync(join(root, "chat-9", "hello.txt"), "utf8"), "nine");
	assert.equal(existsSync(join(root, "pdw-chat-7")), false);
	assert.equal(existsSync(join(root, "pdw-chat-9")), false);
});

test("call timeout and reply cap defaults are generous and env-overridable", (t) => {
	const savedTimeout = process.env.PDW_FILE_WORKER_TIMEOUT_MS;
	const savedCap = process.env.PDW_FILE_WORKER_MAX_REPLY_BYTES;
	t.after(() => {
		if (savedTimeout === undefined) delete process.env.PDW_FILE_WORKER_TIMEOUT_MS; else process.env.PDW_FILE_WORKER_TIMEOUT_MS = savedTimeout;
		if (savedCap === undefined) delete process.env.PDW_FILE_WORKER_MAX_REPLY_BYTES; else process.env.PDW_FILE_WORKER_MAX_REPLY_BYTES = savedCap;
	});
	delete process.env.PDW_FILE_WORKER_TIMEOUT_MS;
	delete process.env.PDW_FILE_WORKER_MAX_REPLY_BYTES;
	assert.equal(fileWorkerCallTimeoutMs(), FILE_WORKER_DEFAULT_CALL_TIMEOUT_MS);
	assert.equal(fileWorkerMaxReplyBytes(), FILE_WORKER_DEFAULT_MAX_REPLY_BYTES);
	process.env.PDW_FILE_WORKER_TIMEOUT_MS = "250";
	process.env.PDW_FILE_WORKER_MAX_REPLY_BYTES = "4096";
	assert.equal(fileWorkerCallTimeoutMs(), 250);
	assert.equal(fileWorkerMaxReplyBytes(), 4096);
	process.env.PDW_FILE_WORKER_TIMEOUT_MS = "not-a-number";
	process.env.PDW_FILE_WORKER_MAX_REPLY_BYTES = "-1";
	assert.equal(fileWorkerCallTimeoutMs(), FILE_WORKER_DEFAULT_CALL_TIMEOUT_MS, "invalid falls back to the default");
	assert.equal(fileWorkerMaxReplyBytes(), FILE_WORKER_DEFAULT_MAX_REPLY_BYTES, "invalid falls back to the default");
});

test("a read that never returns times out, kills the worker, and the next call starts fresh", { skip: SKIP_SANDBOX }, async (t) => {
	const { root, bind } = setup(t);
	writeFileSync(join(root, "after.txt"), "still alive");
	try {
		execFileSync("mkfifo", [join(root, "pipe")]);
	} catch {
		t.skip("mkfifo unavailable in this environment");
		return;
	}
	const saved = process.env.PDW_FILE_WORKER_TIMEOUT_MS;
	process.env.PDW_FILE_WORKER_TIMEOUT_MS = "300";
	t.after(() => {
		if (saved === undefined) delete process.env.PDW_FILE_WORKER_TIMEOUT_MS; else process.env.PDW_FILE_WORKER_TIMEOUT_MS = saved;
	});
	await assert.rejects(call(bind, "readTextFile", ["/workspace/pipe"]), (e: any) => e?.code === "worker_timeout" && /timed out/.test(String(e?.message)));
	delete process.env.PDW_FILE_WORKER_TIMEOUT_MS;
	const r = await call(bind, "readTextFile", ["/workspace/after.txt"]);
	assert.equal(r.ok, true, JSON.stringify(r));
	assert.equal(r.value, "still alive");
});

test("a reply over the cap kills the worker and rejects instead of buffering unboundedly", { skip: SKIP_SANDBOX }, async (t) => {
	const { root, bind } = setup(t);
	writeFileSync(join(root, "big.txt"), "x".repeat(64 * 1024));
	writeFileSync(join(root, "small.txt"), "tiny");
	const saved = process.env.PDW_FILE_WORKER_MAX_REPLY_BYTES;
	process.env.PDW_FILE_WORKER_MAX_REPLY_BYTES = "1024";
	t.after(() => {
		if (saved === undefined) delete process.env.PDW_FILE_WORKER_MAX_REPLY_BYTES; else process.env.PDW_FILE_WORKER_MAX_REPLY_BYTES = saved;
	});
	await assert.rejects(call(bind, "readTextFile", ["/workspace/big.txt"]), (e: any) => e?.code === "reply_too_large");
	const r = await call(bind, "readTextFile", ["/workspace/small.txt"]);
	assert.equal(r.ok, true, JSON.stringify(r));
	assert.equal(r.value, "tiny");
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

test("worker listDir lists visible entries sorted dirs first and hides dotfiles (FOLDER-FILES)", { skip: SKIP_SANDBOX }, async (t) => {
	const { root, bind } = setup(t);
	mkdirSync(join(root, "sub"), { recursive: true });
	writeFileSync(join(root, "b.txt"), "bb");
	writeFileSync(join(root, "a.txt"), "a");
	writeFileSync(join(root, ".hidden"), "h");
	mkdirSync(join(root, ".staging"), { recursive: true });
	writeFileSync(join(root, "sub", "inner.txt"), "i");
	const listed = await call(bind, "listDir", ["/workspace"]);
	assert.equal(listed.ok, true, JSON.stringify(listed));
	assert.deepEqual(listed.value.map((e: any) => e.name), ["sub", "a.txt", "b.txt"]);
	assert.deepEqual(listed.value.map((e: any) => e.kind), ["directory", "file", "file"]);
	assert.equal(listed.value[1].size, 1);
	assert.equal(typeof listed.value[0].mtimeMs, "number");
	const sub = await call(bind, "listDir", ["/workspace/sub"]);
	assert.deepEqual(sub.value.map((e: any) => e.name), ["inner.txt"]);
	const missing = await call(bind, "listDir", ["/workspace/nope"]);
	assert.equal(missing.ok, false, JSON.stringify(missing));
	assert.equal(missing.error.code, "not_found");
	const file = await call(bind, "listDir", ["/workspace/a.txt"]);
	assert.equal(file.ok, false, JSON.stringify(file));
	assert.equal(file.error.code, "not_directory");
});

test("worker listDir refuses a symlinked directory and lists symlink entries inertly (FOLDER-FILES)", { skip: SKIP_SANDBOX }, async (t) => {
	const { root, bind } = setup(t);
	const outside = mkdtempSync(join(tmpdir(), "pdw-worker-out-"));
	t.after(() => rmSync(outside, { recursive: true, force: true }));
	writeFileSync(join(outside, "secret.txt"), "outside-secret");
	mkdirSync(join(root, "real"), { recursive: true });
	symlinkSync(join(outside, "secret.txt"), join(root, "link.txt"));
	symlinkSync(outside, join(root, "escape"), "dir");
	const listed = await call(bind, "listDir", ["/workspace"]);
	assert.equal(listed.ok, true, JSON.stringify(listed));
	const byName: Record<string, string> = {};
	for (const e of listed.value) byName[e.name] = e.kind;
	assert.equal(byName["link.txt"], "symlink");
	assert.equal(byName["escape"], "symlink");
	assert.equal(byName["real"], "directory");
	const through = await call(bind, "listDir", ["/workspace/escape"]);
	assert.equal(through.ok, false, JSON.stringify(through));
	assert.equal(through.error.code, "permission_denied");
});

test("worker readerOpen with noFollow refuses symlinked components (FOLDER-FILES)", { skip: SKIP_SANDBOX }, async (t) => {
	const { root, bind } = setup(t);
	const outside = mkdtempSync(join(tmpdir(), "pdw-worker-out-"));
	t.after(() => rmSync(outside, { recursive: true, force: true }));
	writeFileSync(join(outside, "secret.txt"), "outside-secret");
	symlinkSync(join(outside, "secret.txt"), join(root, "link.txt"));
	symlinkSync(outside, join(root, "escape"), "dir");
	const direct = await callFileWorker(bind, "readerOpen", { path: "/workspace/link.txt", options: { noFollow: true } });
	assert.equal(direct.ok, false, JSON.stringify(direct));
	const through = await callFileWorker(bind, "readerOpen", { path: "/workspace/escape/secret.txt", options: { noFollow: true } });
	assert.equal(through.ok, false, JSON.stringify(through));
	assert.equal(through.error.code, "permission_denied");
});
