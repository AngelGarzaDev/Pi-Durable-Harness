// Runner: executes the agent's file and shell operations. It holds NO credentials and only sees WORKSPACE.
// Runs in its own container in production; the app reaches it over an internal network only.
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { AsyncLocalStorage } from "node:async_hooks";
import { bearerMatches, insideRoot } from "./guard.js";
import { allowedUnderScope, scopeFromHeader, scopeRoot, type Scope } from "./confine.js";
import { sandboxArgv, sandboxArgvForDir, sandboxHint, type EgressSetup } from "./sandbox.js";
import { startEgressRelay } from "./egress.js";
import { execFileSync } from "node:child_process";
import { makeBranchBundle, PUSH_BRANCH_OK } from "./git-bundle.js";
import { FOLDER_RE, normalizeRepoDirectory } from "../shared/confine.js";
import { STAGE_MAX_AGE_MS, UPLOAD_TMP_MAX_AGE_MS } from "./staging.js";
import { callFileWorker, configureFileWorkers, stopAllFileWorkers, type FileWorkerBind } from "./file-worker-client.js";
import { callTool, listTools, startServer, stopServer, stopAll, MCP_SANDBOX_UNAVAILABLE } from "./mcp.js";
import { browserViaService } from "./browser-client.js";
import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/chord/context";
import { ExecutionError, FileError } from "@earendil-works/pi-durable/env";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import type { Context } from "@earendil-works/chord/context";

const WORKSPACE = process.env.WORKSPACE_DIR ?? "/workspace";
const PORT = Number(process.env.RUNNER_PORT ?? 7000);
const HOST = process.env.RUNNER_HOST ?? "0.0.0.0";
const env = new NodeExecutionEnv({ cwd: WORKSPACE });
const HANDLE_IDLE_MS = 60_000;
const MAX_BODY = 16 * 1024 * 1024;
// One uploaded file at most 1 GiB (security audit D6). Same value as src/uploads.ts UPLOAD_MAX_BYTES.
const UPLOAD_MAX_BYTES = 1024 * 1024 * 1024;
// Shared secret with the app. Without it any container on the internal network could run shell commands.
const RUNNER_TOKEN = readFileSync(process.env.RUNNER_TOKEN_FILE ?? "/run/secrets/runner_token", "utf8").trim();
if (RUNNER_TOKEN.length < 32) throw new Error("runner token file is missing or too short (need at least 32 characters)");
// Browser container token: non-crashing, so the runner still starts (and reports a clear message) when the
// browser service/secret is not deployed yet. See browser/server.ts and docs/UPGRADING.md.
const BROWSER_URL = process.env.BROWSER_URL ?? "http://browser:7000";
const BROWSER_TOKEN = (() => { try { return readFileSync(process.env.BROWSER_TOKEN_FILE ?? "/run/secrets/browser_token", "utf8").trim(); } catch { return process.env.BROWSER_TOKEN ?? ""; } })();

// File operations (Phase 5): the runner forwards every chat file request to a small worker running inside
// the chat's bubblewrap sandbox (runner/file-worker.ts via runner/file-worker-client.ts) and never opens a
// workspace file itself. The bind a request uses follows its scope: a confined chat's folder at
// /workspace/<folder>, the whole workspace at /workspace for an orchestrator or a scopeless request — the
// same binds exec and MCP use. Inside the sandbox the virtual path and the real path coincide, so paths go
// to the worker unchanged (in the app's /workspace/... spelling); results are mapped back to host paths
// (hostify) so the app sees exactly what it saw when the runner did the work itself.
const FILE_METHODS = new Set(["absolutePath", "joinPath", "canonicalPath", "exists", "fileInfo", "readTextFile", "writeFile", "flushDir", "listDir"]);
function wholeBind(): FileWorkerBind {
	return { bindDir: ROOT, mount: VIRTUAL_ROOT };
}
function currentBind(): FileWorkerBind {
	const scope = requestScope.getStore();
	if (scope && !scope.orchestrator) return { bindDir: scopeBase(scope), mount: `${VIRTUAL_ROOT}/${scope.folder}` };
	return wholeBind();
}
function hostify(v: unknown): unknown {
	if (typeof v === "string") {
		if (v === VIRTUAL_ROOT) return ROOT;
		if (v.startsWith(VIRTUAL_ROOT + "/")) return ROOT + v.slice(VIRTUAL_ROOT.length);
		return v;
	}
	if (Array.isArray(v)) return v.map(hostify);
	if (v && typeof v === "object") {
		if ("$bytes" in (v as Record<string, unknown>)) return v;
		const out: Record<string, unknown> = {};
		for (const [k, val] of Object.entries(v as Record<string, unknown>)) out[k] = hostify(val);
		return out;
	}
	return v;
}
async function workerCall(op: string, payload: Record<string, unknown> = {}, bind: FileWorkerBind = currentBind()): Promise<any> {
	try {
		return await callFileWorker(bind, op, payload);
	} catch (e: any) {
		if (e?.code === "sandbox_unavailable") {
			return { ok: false, error: { kind: "file", code: "unknown", message: "file operations unavailable: the sandbox (bwrap) is not available in the runner" } };
		}
		return { ok: false, error: { kind: "file", code: "unknown", message: String(e?.message ?? e) } };
	}
}

// Defense in depth: file paths must resolve inside WORKSPACE (symlinks followed). The container mount is the real boundary.
const ROOT = realpathSync(WORKSPACE);
// Bubblewrap for confined chats' bash (runner/sandbox.ts). Checked once at start by really running it, so a
// missing binary or a seccomp block shows up here, not as a silent unsandboxed run. Set BWRAP_BIN to override.
const BWRAP_BIN = process.env.BWRAP_BIN ?? "bwrap";
const BWRAP_AVAILABLE = (() => {
	try {
		// Same argv as a real confined command (sandboxArgvForDir), run against the workspace root.
		const [bin, ...rest] = sandboxArgvForDir(ROOT, "/bin/sh", ["-c", "test -d /workspace"], BWRAP_BIN);
		execFileSync(bin!, rest, { stdio: "ignore", timeout: 5000 });
		return true;
	} catch {
		console.error("runner: bubblewrap sandbox unavailable; bash is refused for confined chats");
		return false;
	}
})();
// The app and the agent always say "/workspace" (VIRTUAL_ROOT); map it onto the real directory here. In the container
// both are the same path, so this is a no-op there.
const VIRTUAL_ROOT = process.env.WORKSPACE_VIRTUAL ?? "/workspace";
function toHost(path: string): string {
	if (path === VIRTUAL_ROOT) return ROOT;
	if (path.startsWith(VIRTUAL_ROOT + "/")) return ROOT + path.slice(VIRTUAL_ROOT.length);
	return path;
}
// Phase 5 file workers (runner/file-worker-client.ts): started lazily inside the sandbox on first use.
configureFileWorkers({ bwrap: BWRAP_BIN, root: ROOT, available: BWRAP_AVAILABLE });
// The chat's scope for the current request (from the x-confine header). Each request runs in its own async context,
// so concurrent chats cannot see each other's scope.
const requestScope = new AsyncLocalStorage<Scope | undefined>();
// The directory a path is taken relative to (the chat folder, or the workspace root for an orchestrator).
function scopeBase(scope: Scope): string {
	return scopeRoot(ROOT, scope) ?? ROOT;
}
// True when a virtual path may be used by the current request. With a confinement scope the path must stay inside
// the chat folder (or the workspace for an orchestrator); with no scope the workspace boundary applies as before.
function insideWorkspace(path: unknown): boolean {
	if (typeof path !== "string") return false;
	const scope = requestScope.getStore();
	if (scope) return allowedUnderScope(ROOT, scope, scopeBase(scope), toHost(path));
	return insideRoot(ROOT, toHost(path));
}
function refusedOutside(path: string) {
	const scope = requestScope.getStore();
	const confined = scope !== undefined && !scope.orchestrator;
	const message = confined
		? `path is outside this chat's folder ${scope.folder}: ${path}. Use a path inside /workspace/${scope.folder} (this chat's folder is /workspace/${scope.folder}).`
		: `path is outside the workspace: ${path}`;
	return { ok: false, error: { kind: "file", code: "permission_denied", message, path } };
}
const PATH_METHODS = new Set(["absolutePath", "canonicalPath", "exists", "fileInfo", "readTextFile", "writeFile", "flushDir", "listDir"]);

// Reader handles live in the worker now (Phase 5); this map is routing only: which bind owns the handle.
type Handle = { bind: FileWorkerBind; timer: NodeJS.Timeout };
const handles = new Map<string, Handle>();

function touch(id: string) {
	const h = handles.get(id);
	if (!h) return undefined;
	clearTimeout(h.timer);
	h.timer = setTimeout(() => void closeHandle(id), HANDLE_IDLE_MS);
	return h;
}
async function closeHandle(id: string) {
	const h = handles.get(id);
	if (!h) return;
	clearTimeout(h.timer);
	handles.delete(id);
	await workerCall("readerOp", { handle: id, readerOp: "close", args: [] }, h.bind);
}

// Errors cross the wire as plain data; the app rebuilds FileError / ExecutionError from `code`.
function encodeError(e: unknown) {
	if (e instanceof FileError) return { kind: "file", code: e.code, message: e.message, path: e.path };
	if (e instanceof ExecutionError) return { kind: "exec", code: e.code, message: e.message, spillPath: e.spillPath };
	return { kind: "file", code: "unknown", message: String(e) };
}
function decodeValue(v: unknown): unknown {
	if (v && typeof v === "object" && "$bytes" in v) return new Uint8Array(Buffer.from((v as { $bytes: string }).$bytes, "base64"));
	return v;
}

async function readBody(req: IncomingMessage): Promise<any> {
	const chunks: Buffer[] = [];
	let size = 0;
	for await (const c of req) {
		size += (c as Buffer).length;
		if (size > MAX_BODY) throw new Error("body too large");
		chunks.push(c as Buffer);
	}
	return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
}
// Raw bytes (not JSON) for file uploads, same size limit as the other bodies.
async function readRaw(req: IncomingMessage): Promise<Buffer> {
	const chunks: Buffer[] = [];
	let size = 0;
	for await (const c of req) {
		size += (c as Buffer).length;
		if (size > MAX_BODY) throw new Error("body too large");
		chunks.push(c as Buffer);
	}
	return Buffer.concat(chunks);
}

// Streams one uploaded file through the file worker (Phase 5): x-upload-path is the wanted virtual path;
// x-upload-tries says how many names to try (name, name-2, name-3, ...). Chunks are forwarded as base64
// NDJSON; the worker writes a hidden temp file first, then hard-links to the first free name, so an existing
// file is never overwritten. The 1 GiB cap is counted here as the body arrives.
async function handleUpload(req: IncomingMessage, res: ServerResponse) {
	const path = req.headers["x-upload-path"];
	const tries = Number(req.headers["x-upload-tries"] ?? 1);
	if (typeof path !== "string" || !path.startsWith(VIRTUAL_ROOT + "/") || !insideWorkspace(path) || !Number.isInteger(tries) || tries < 1 || tries > 50) {
		req.resume();
		return send(res, 400, { ok: false, error: `path is outside the workspace: ${String(path)}` });
	}
	if (Number(req.headers["content-length"] ?? 0) > UPLOAD_MAX_BYTES) {
		req.resume();
		return send(res, 413, { ok: false, error: "file too large" });
	}
	const bind = currentBind();
	let begin: any;
	try {
		begin = await callFileWorker(bind, "uploadBegin", { path, tries });
	} catch {
		req.resume();
		return send(res, 503, { ok: false, error: "file operations unavailable: the sandbox (bwrap) is not available in the runner" });
	}
	if (begin.status !== 200) {
		req.resume();
		return send(res, typeof begin.status === "number" ? begin.status : 500, begin.body ?? { ok: false, error: "upload failed" });
	}
	const uploadId = begin.uploadId;
	// Expected length from content-length, when the client sent a numeric one (it may be absent for a
	// chunked body, e.g. the app's streamed fetch). Checked against the received size at the end.
	const rawLength = Array.isArray(req.headers["content-length"]) ? req.headers["content-length"][0] : req.headers["content-length"];
	const expectedLength = rawLength !== undefined && rawLength.trim() !== "" && Number.isFinite(Number(rawLength)) ? Number(rawLength) : undefined;
	let size = 0;
	let tooLarge = false;
	// Any stream/worker read error aborts the upload (bug 3): the partial temp is deleted and never
	// linked into place, whatever the size. Too-large keeps its own 413 path and takes precedence.
	let aborted = false;
	try {
		for await (const chunk of req) {
			const buf = chunk as Buffer;
			size += buf.length;
			if (size > UPLOAD_MAX_BYTES) {
				tooLarge = true;
				continue;
			}
			if (!tooLarge && !aborted) {
				const r = await callFileWorker(bind, "uploadChunk", { uploadId, dataB64: buf.toString("base64") });
				if (r?.tooLarge) tooLarge = true;
				else if (r?.status !== undefined || r?.ok === false || r?.error !== undefined) aborted = true;
			}
		}
	} catch {
		aborted = true;
		tooLarge = size > UPLOAD_MAX_BYTES;
	}
	// A client that drops mid-body may end the stream without an iterator error: then the HTTP message is
	// incomplete (req.complete false) and/or the received size disagrees with content-length.
	if (!aborted && !tooLarge && (!req.complete || (expectedLength !== undefined && size !== expectedLength))) aborted = true;
	if (tooLarge || aborted) {
		// Clean up the temp file in the worker before replying (the old finally-cleanup guarantee, BUG-15).
		await callFileWorker(bind, "uploadAbort", { uploadId }).catch(() => {});
		if (res.destroyed || res.writableEnded) return;
		try {
			return send(res, tooLarge ? 413 : 400, { ok: false, error: tooLarge ? "file too large" : "upload aborted" });
		} catch {
			return;
		}
	}
	let end: any;
	try {
		end = await callFileWorker(bind, "uploadEnd", { uploadId });
	} catch {
		return send(res, 500, { ok: false, error: "upload failed" });
	}
	return send(res, end.status, end.body);
}

// Staged folder uploads (see runner/staging.ts, executed by the file worker). Paths are virtual
// (/workspace/...) like the other routes; inside the sandbox they are the same paths.
function stageReply(result: any) {
	if (result?.error?.kind) return { ok: false, status: 500, error: result.error.message };
	return result.ok ? { ok: true, name: result.name, path: result.path.startsWith(VIRTUAL_ROOT) ? result.path : result.path.replace(ROOT, VIRTUAL_ROOT) } : { ok: false, status: result.status, error: result.error };
}
async function handleStageCommit(body: { staging?: unknown; dir?: unknown; name?: unknown }) {
	const staging = typeof body.staging === "string" ? body.staging : "";
	const dir = typeof body.dir === "string" ? body.dir : "";
	if (!staging.startsWith(VIRTUAL_ROOT + "/") || !insideWorkspace(staging) || !insideWorkspace(dir)) return { ok: false, status: 400, error: "path is outside the workspace" };
	return workerCall("stageCommit", { staging, dir, name: typeof body.name === "string" ? body.name : "" });
}
async function handleStageDiscard(body: { path?: unknown }) {
	const path = typeof body.path === "string" ? body.path : "";
	if (!path.startsWith(VIRTUAL_ROOT + "/") || !insideWorkspace(path)) return { ok: false, status: 400, error: "path is outside the workspace" };
	return workerCall("stageDiscard", { path });
}
// Deletes one workspace folder and everything in it (runner/folders/delete.ts, executed by the file worker on
// the whole-workspace bind). No confinement scope applies here: the app only calls this after the person
// re-entered the app token, for a folder a chat uses.
async function handleFolderDelete(body: { folder?: unknown }) {
	const result = await workerCall("folderDelete", { folder: body?.folder }, wholeBind());
	if (result?.error?.kind) return { ok: false, status: 500, error: result.error.message };
	return result.ok ? { ok: true } : { ok: false, status: result.status, error: result.error };
}
// Renames one workspace folder (runner/folders/rename.ts, executed by the file worker). Same scope note as
// delete: the app only calls this for a folder a chat uses, with a new name no chat uses, and a rename is
// reversible.
async function handleFolderRename(body: { folder?: unknown; newFolder?: unknown }) {
	const result = await workerCall("folderRename", { folder: body?.folder, newFolder: body?.newFolder }, wholeBind());
	if (result?.error?.kind) return { ok: false, status: 500, error: result.error.message };
	return result.ok ? { ok: true } : { ok: false, status: result.status, error: result.error };
}
// Adopts retired pdw-chat-<id> folders into chat-<id> at app start-up, batched in one call
// (runner/folders/adopt.ts, executed by the file worker — the runner process no longer renames
// workspace folders itself). Same scope note as delete/rename: the app only calls this for numeric
// ids the start-up migration assigned chat-<id>. Mirrors handleFolderDelete: a worker error kind
// (e.g. sandbox unavailable) surfaces as a 500, otherwise the plain batch object passes through.
async function handleFolderAdoptAll(body: { ids?: unknown }) {
	if (!Array.isArray(body?.ids) || !body.ids.every((id) => typeof id === "string")) {
		return { ok: false, status: 400, error: "A list of numeric chat id strings is required." };
	}
	const result = await workerCall("folderAdoptAll", { ids: body.ids }, wholeBind());
	if (result?.error?.kind) return { ok: false, status: 500, error: result.error.message };
	return result;
}
function send(res: ServerResponse, status: number, body: unknown) {
	res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
}

// Approval-gated push: a bundle of a branch (main or agent/<name>-<task>) for the app to check and, after approval, push.
// folder is the chat folder under the workspace; a real folder is required (no workspace-root repo).
// Only a plain folder name is accepted, so the repo is always WORKSPACE/<folder>[/<directory>], never a path outside it.
const FOLDER_OK = FOLDER_RE;
async function handleGitBundle(body: { branch?: unknown; folder?: unknown; directory?: unknown }, res: ServerResponse) {
	if (typeof body?.branch !== "string" || !PUSH_BRANCH_OK.test(body.branch)) {
		return send(res, 400, { ok: false, error: "Only main or an agent/<name>-<task> branch can be pushed." });
	}
	const branch = body.branch;
	const folder = body.folder;
	if (typeof folder !== "string" || !FOLDER_OK.test(folder) || folder.includes("..")) {
		return send(res, 400, { ok: false, error: "Folder must be a plain folder name under the workspace." });
	}
	const directory = normalizeRepoDirectory(body.directory);
	if (directory === undefined) {
		return send(res, 400, { ok: false, error: "Directory must be a relative path inside the chat folder (for example \"Pi-Durable-Harness\"), with no absolute path or \"..\" segments." });
	}
	const repo = join(ROOT, folder);
	// Phase 2: the bundle runs inside the sandbox (one execution path) and the bytes come back on stdout,
	// confined to the chat folder.
	if (!BWRAP_AVAILABLE) {
		return send(res, 503, { ok: false, error: "Could not make a bundle: the sandbox (bwrap) is not available in the runner." });
	}
	// Only a folder with its own .git directory is a repo; never fall back to a parent repository (BUG-03:
	// a .git file/symlink pointing elsewhere is refused). Checked inside the sandbox by the file worker
	// (Phase 5): the runner process does not open workspace files itself.
	const repoOkR = await workerCall("repoOk", { directory }, { bindDir: repo, mount: `${VIRTUAL_ROOT}/${folder}` });
	if (!repoOkR?.ok) {
		return send(res, 422, { ok: false, error: `Could not make a bundle: the workspace has no repository or no ${branch} branch.` });
	}
	const scope: Scope = { folder, orchestrator: false };
	const repoInside = directory ? `${VIRTUAL_ROOT}/${folder}/${directory}` : `${VIRTUAL_ROOT}/${folder}`;
	const made = await makeBranchBundle(repoInside, branch, {
		argvFor: (program, args) => sandboxArgv(ROOT, scope, program, args, BWRAP_BIN, VIRTUAL_ROOT)!,
	});
	if (!made.ok) return send(res, made.status, { ok: false, error: made.error });
	res.writeHead(200, { "content-type": "application/octet-stream", "content-length": String(made.bytes.length) }).end(made.bytes);
}

async function handleCall(body: { method: string; args: unknown[] }) {
	if (typeof body.method !== "string" || !FILE_METHODS.has(body.method)) {
		return { ok: false, error: { kind: "file", code: "not_supported", message: `unknown method ${String(body.method)}` } };
	}
	const args = (Array.isArray(body.args) ? body.args : []).map(decodeValue);
	if (PATH_METHODS.has(body.method)) {
		if (typeof args[0] !== "string") return { ok: false, error: { kind: "file", code: "invalid", message: "path must be a string" } };
		if (!insideWorkspace(args[0])) return refusedOutside(args[0]);
		// The virtual path goes to the worker unchanged: inside the sandbox it is the same path.
	}
	const r = await workerCall("call", { method: body.method, args });
	if (r?.ok) r.value = hostify(r.value);
	return r;
}

async function handleOpenReader(body: { path: string; options?: { noFollow?: boolean } }) {
	if (!insideWorkspace(body.path)) return refusedOutside(String(body.path));
	const bind = currentBind();
	const r = await workerCall("readerOpen", { path: body.path, options: body.options }, bind);
	if (!r.ok) return r;
	const id = r.value.handle as string;
	handles.set(id, { bind, timer: setTimeout(() => void closeHandle(id), HANDLE_IDLE_MS) });
	return { ok: true, value: { handle: id } };
}

async function handleReaderOp(body: { handle: string; op: string; args: any[] }) {
	const h = touch(body.handle);
	if (!h) return { ok: false, error: { kind: "file", code: "invalid", message: "unknown or expired reader handle" } };
	const r = await workerCall("readerOp", { handle: body.handle, readerOp: body.op, args: body.args ?? [] }, h.bind);
	if (body.op === "close") {
		handles.delete(body.handle);
		clearTimeout(h.timer);
	} else if (r?.ok) {
		r.value = hostify(r.value);
	}
	return r;
}

// Streams shell output as NDJSON lines: {t:"out",text,info} ..., then {t:"done",result}.
// If the app disconnects, the command is aborted.
// The filtered proxy path for sandboxed commands with internet on (runner/egress.ts, Phase 1): the
// filter itself is the egress container; the runner only relays the sandbox unix socket to it.
// Started on first use, once per process. EGRESS_HOST/EGRESS_PORT name the service (compose sets them).
let egressReady: Promise<EgressSetup> | undefined;
function egressSetup(): Promise<EgressSetup> {
	// A rejected start must not be cached forever; clear it so the next request retries.
	if (!egressReady) {
		const host = process.env.EGRESS_HOST ?? "egress";
		const port = Number(process.env.EGRESS_PORT ?? 3128);
		egressReady = startEgressRelay(join(tmpdir(), `pdw-egress-${process.pid}`), host, port).then((e) => ({ socketDir: e.dir, node: process.execPath }));
		egressReady.catch(() => { egressReady = undefined; });
	}
	return egressReady;
}

// Runs a chat command inside bubblewrap (see runner/sandbox.ts). Phase 2: every chat runs this way — confined
// (its folder bound) and orchestrator (the whole workspace bound) alike. Refuses when bwrap is not available:
// there is no unsandboxed fallback. Only string commands run through the shell; argv commands are passed to
// bwrap directly (no shell parsing).
async function runSandboxed(command: string | string[], hostCwd: string, ctx: Context, options: any, scope: Scope): Promise<unknown> {
	if (!BWRAP_AVAILABLE) {
		return { ok: false, error: { kind: "exec", code: "sandbox_unavailable", message: "bash is unavailable: the sandbox (bwrap) is not available in the runner. Ask the operator to enable the sandbox." } };
	}
	const shell = ["/bin/sh", "-c"];
	const argvInner = typeof command === "string" ? [...shell, command] : command;
	const [program, ...args] = argvInner;
	if (program === undefined) return { ok: false, error: { kind: "exec", code: "spawn_error", message: "Empty argv: no program to run" } };
	const egress = scope.internet === true ? await egressSetup() : undefined;
	const argv = sandboxArgv(ROOT, scope, program, args, BWRAP_BIN, VIRTUAL_ROOT, egress);
	if (!argv) return { ok: false, error: { kind: "exec", code: "invalid", message: "sandbox refused the scope" } };
	// cwd inside the sandbox. Host cwd is already checked to be inside the scope. Confined: the folder or a
	// subdirectory of it. Orchestrator: the same relative path under the workspace bind at VIRTUAL_ROOT.
	const rel = hostCwd.startsWith(ROOT + "/") ? hostCwd.slice(ROOT.length + 1) : "";
	let sandboxCwd: string;
	if (scope.orchestrator) {
		sandboxCwd = VIRTUAL_ROOT + (rel ? `/${rel}` : "");
	} else {
		const folderPrefix = scope.folder + "/";
		const inside = rel === scope.folder ? "" : rel.startsWith(folderPrefix) ? rel.slice(folderPrefix.length) : "";
		sandboxCwd = `${VIRTUAL_ROOT}/${scope.folder}` + (inside ? `/${inside}` : "");
	}
	const wrapped = [...argv.slice(0, argv.indexOf("--chdir") + 1), sandboxCwd, ...argv.slice(argv.indexOf("--chdir") + 2)];
	// Keep the tail of the output so a failed command can be explained after it ends (see sandboxHint).
	let tail = "";
	const onOutput = (text: string, c: Context, info: unknown) => {
		tail = (tail + text).slice(-8192);
		return options.onOutput(text, c, info);
	};
	const r = await env.exec(wrapped, { ...options, cwd: "/", onOutput } as any, ctx);
	if (r.ok && (r.value as { exitCode?: number }).exitCode !== 0) {
		const hint = sandboxHint(tail, scope.folder, scope.orchestrator);
		if (hint !== undefined) options.onOutput(`\n${hint}\n`, ctx, { stream: "stderr" });
	}
	return r.ok ? { ok: true, value: r.value } : { ok: false, error: encodeError(r.error) };
}

async function handleExec(body: { command: string | string[]; options?: Record<string, unknown> }, req: IncomingMessage, res: ServerResponse) {
	const controller = new AbortController();
	res.on("close", () => { if (!res.writableEnded) controller.abort(); });
	res.writeHead(200, { "content-type": "application/x-ndjson" });
	const ctx = withAbortSignal(controller.signal, BACKGROUND_CONTEXT);
	const options = { ...(body.options ?? {}), cwd: toHost((body.options?.cwd as string | undefined) ?? VIRTUAL_ROOT),
		onOutput: (text: string, _c: Context, info: unknown) => res.write(JSON.stringify({ t: "out", text, info }) + "\n") };
	const cwd = String(options.cwd);
	if (!insideWorkspace(cwd)) {
		res.end(JSON.stringify({ t: "done", result: refusedOutside(cwd) }) + "\n");
		return;
	}
	if (!(typeof body.command === "string" || (Array.isArray(body.command) && body.command.every((c) => typeof c === "string")))) {
		res.end(JSON.stringify({ t: "done", result: { ok: false, error: { kind: "exec", code: "invalid", message: "command must be a string or an array of strings" } } }) + "\n");
		return;
	}
	// One execution path (Phase 2): every command runs inside bubblewrap. A request with no scope (the old
	// behaviour) gets the orchestrator scope: the whole workspace bound, no internet. If bwrap is missing or
	// cannot start, the command is refused: never run unsandboxed.
	const scope = requestScope.getStore() ?? { folder: "workspace", orchestrator: true };
	try {
		const r = await runSandboxed(body.command, cwd, ctx, options as any, scope);
		res.end(JSON.stringify({ t: "done", result: r }) + "\n");
	} catch (error) {
		// Setup failures (e.g. the egress relay will not start) must still close the NDJSON stream with a
		// done frame: handleError only ends the response, and the app would report a bare closed connection
		// instead of the real cause. Headers are already sent (200), so the failure rides the done frame.
		console.error("runner exec error:", error);
		const encoded = encodeError(error);
		const wireError = encoded.kind === "exec" ? encoded : { kind: "exec" as const, code: "spawn_error", message: encoded.message };
		res.end(JSON.stringify({ t: "done", result: { ok: false, error: wireError } }) + "\n");
	}
	void req;
}

// The browser tool: the runner forwards one agent-browser command per call to the browser container
// (browser/server.ts, which runs runner/browser.ts) over the internal browser-net. Confined chats ARE allowed:
// Chrome now runs in its own container with no workspace volume, so confinement is preserved by mapping
// /workspace paths onto the chat's scope here (isAllowedHostPath re-checks every file path with insideWorkspace).
async function handleBrowser(body: { args?: unknown; conversationId?: unknown }) {
	const scope = requestScope.getStore();
	const args = Array.isArray(body.args) ? body.args : [];
	const conversationId = typeof body.conversationId === "string" ? body.conversationId : "unknown";
	const baseHost = scope ? scopeBase(scope) : ROOT;
	const r = await browserViaService({
		args, conversationId, baseHost, browserUrl: BROWSER_URL, browserToken: BROWSER_TOKEN,
		virtualBase: scope && !scope.orchestrator ? `${VIRTUAL_ROOT}/${scope.folder}` : VIRTUAL_ROOT,
		isAllowedHostPath: (hostPath: string) => {
			const rel = hostPath.startsWith(ROOT) ? hostPath.slice(ROOT.length) : "";
			return rel.startsWith("/") ? insideWorkspace(VIRTUAL_ROOT + rel) : false;
		},
	});
	return { ok: r.ok, output: r.output, ...(r.exitCode !== undefined ? { exitCode: r.exitCode } : {}) };
}

// The (server, scope-bind) instance key suffix for MCP calls from a scoped request (see handleMcp). A scopeless
// request (the app's global servers) passes undefined, which resolves to the live instance by name and, for stop,
// stops every instance of that server.
function mcpBindKey(): string | undefined {
	const scope = requestScope.getStore();
	if (!scope) return undefined;
	const mount = scope.orchestrator ? VIRTUAL_ROOT : `${VIRTUAL_ROOT}/${scope.folder}`;
	return `${scopeBase(scope)}@${mount}`;
}

// MCP stdio servers. Errors are returned as {ok:false, error:{message}} so the app can show them.
async function handleMcp(op: string, body: any): Promise<unknown> {
	try {
		if (op === "start") {
			// A relative cwd is taken from the workspace root. Anything else must resolve inside the workspace.
			const requested = body.cwd === undefined ? undefined : String(body.cwd).startsWith("/") ? String(body.cwd) : `${VIRTUAL_ROOT}/${body.cwd}`;
			if (requested !== undefined && !insideWorkspace(requested)) return { ok: false, error: { message: "cwd is outside the workspace" } };
			// Stdio servers always run in the sandbox. If bwrap is missing, the server is refused, not started unconfined.
			if (!BWRAP_AVAILABLE) return { ok: false, error: { message: MCP_SANDBOX_UNAVAILABLE } };
			// Phase 2 scope bind: a confined chat's folder only (at /workspace/<folder>), so the server cannot read
			// sibling folders; an orchestrator (or a scopeless app request) gets the whole workspace at VIRTUAL_ROOT.
			// Instances are per (server, bind) in runner/mcp.ts and stop after an idle period.
			const scope = requestScope.getStore();
			const bindDir = scope ? scopeBase(scope) : ROOT;
			const mount = scope && !scope.orchestrator ? `${VIRTUAL_ROOT}/${scope.folder}` : VIRTUAL_ROOT;
			const egress = body.internet === true || body.name === "web" ? await egressSetup() : undefined;
			const sandbox = { bwrap: BWRAP_BIN, root: ROOT, virtualRoot: VIRTUAL_ROOT, egress, bindDir, mount, internet: scope ? scope.internet === true : undefined };
			const { tools } = await startServer({ name: body.name, command: body.command, args: body.args, env: body.env, internet: body.internet === true, timeoutMs: typeof body.timeoutMs === "number" ? body.timeoutMs : undefined, cwd: requested === undefined ? undefined : toHost(requested), files: body.files }, ROOT, sandbox);
			return { ok: true, tools: tools.map((t) => ({ name: t.name, description: t.description ?? "", inputSchema: t.inputSchema })) };
		}
		if (op === "stop") {
			await stopServer(String(body.name), mcpBindKey());
			return { ok: true };
		}
		if (op === "tools") {
			const tools = listTools(String(body.name), mcpBindKey());
			if (!tools) return { ok: false, error: { message: "server is not running" } };
			return { ok: true, tools: tools.map((t) => ({ name: t.name, description: t.description ?? "", inputSchema: t.inputSchema })) };
		}
		if (op === "call") {
			return { ok: true, ...(await callTool(String(body.name), String(body.tool), body.arguments ?? {}, mcpBindKey())) };
		}
		return { ok: false, error: { message: "unknown mcp operation" } };
	} catch (error) {
		return { ok: false, error: { message: error instanceof Error ? error.message : String(error) } };
	}
}

createServer(async (req, res) => {
	try {
		const url = new URL(req.url ?? "/", "http://runner");
		if (req.method === "GET" && url.pathname === "/healthz") return send(res, 200, { ok: true });
		if (!bearerMatches(req.headers.authorization, RUNNER_TOKEN)) return send(res, 401, { error: "unauthorized" });
		if (req.method !== "POST") return send(res, 405, { error: "method not allowed" });
		// Each chat sends its scope (x-confine). A malformed scope is refused, never widened to the workspace.
		const scoped = scopeFromHeader(req.headers["x-confine"]);
		if (!scoped.ok) return send(res, 400, { ok: false, error: "malformed x-confine scope" });
		return await requestScope.run(scoped.scope, () => route(url, req, res));
	} catch (error) {
		return handleError(error, req, res);
	}
}).listen(PORT, HOST, () => console.log(`runner listening on ${HOST}:${PORT}, workspace ${WORKSPACE}`));

async function route(url: URL, req: IncomingMessage, res: ServerResponse): Promise<void> {
	{
		if (url.pathname === "/v1/upload") return await handleUpload(req, res);
		if (url.pathname === "/v1/stage/commit") return send(res, 200, stageReply(await handleStageCommit(await readBody(req))));
		if (url.pathname === "/v1/stage/discard") return send(res, 200, stageReply(await handleStageDiscard(await readBody(req))));
		if (url.pathname === "/v1/folder/delete") return send(res, 200, await handleFolderDelete(await readBody(req)));
		if (url.pathname === "/v1/folder/rename") return send(res, 200, await handleFolderRename(await readBody(req)));
		if (url.pathname === "/v1/folder/adopt-private-all") return send(res, 200, await handleFolderAdoptAll(await readBody(req)));
		if (url.pathname === "/v1/git/bundle") return await handleGitBundle(await readBody(req), res);
		if (url.pathname === "/v1/call") return send(res, 200, await handleCall(await readBody(req)));
		if (url.pathname === "/v1/reader/open") return send(res, 200, await handleOpenReader(await readBody(req)));
		if (url.pathname === "/v1/reader") return send(res, 200, await handleReaderOp(await readBody(req)));
		if (url.pathname === "/v1/exec") return await handleExec(await readBody(req), req, res);
		if (url.pathname === "/v1/browser") return send(res, 200, await handleBrowser(await readBody(req)));
		if (url.pathname.startsWith("/v1/mcp/")) return send(res, 200, await handleMcp(url.pathname.slice("/v1/mcp/".length), await readBody(req)));
		return send(res, 404, { error: "not found" });
	}
}

function handleError(error: unknown, req: IncomingMessage, res: ServerResponse) {
	// BUG-15: a malformed JSON body is a client error, not a 500.
	if (error instanceof SyntaxError) {
		if (!res.headersSent) send(res, 400, { ok: false, error: "invalid JSON" });
		else res.end();
		return;
	}
	if (error instanceof Error && error.message === "body too large") {
		// Close the connection: the rest of the oversized upload is not read.
		if (!res.headersSent) res.writeHead(413, { "content-type": "application/json", connection: "close" }).end(JSON.stringify({ error: "body too large" }));
		req.destroy();
		return;
	}
	console.error("runner error:", error);
	if (!res.headersSent) send(res, 500, { ok: false, error: { kind: "file", code: "unknown", message: "runner error" } });
	else res.end();
}

// Remove abandoned staging folders (a tab closed mid-upload) at start and then hourly, via the file
// worker on the whole-workspace bind (Phase 5: the runner process does not touch workspace files itself).
function sweepStagingViaWorker() {
	void callFileWorker(wholeBind(), "sweep", { maxAgeMs: STAGE_MAX_AGE_MS, uploadMaxAgeMs: UPLOAD_TMP_MAX_AGE_MS }).catch(() => {});
}
sweepStagingViaWorker();
setInterval(sweepStagingViaWorker, 60 * 60 * 1000).unref();

// Stop MCP servers and file workers (child processes) when the runner is asked to stop.
for (const sig of ["SIGTERM", "SIGINT"] as const) process.on(sig, () => void Promise.all([stopAll(), stopAllFileWorkers()]).finally(() => process.exit(0)));
