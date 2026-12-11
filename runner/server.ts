// Runner: executes the agent's file and shell operations. It holds NO credentials and only sees WORKSPACE.
// Runs in its own container in production; the app reaches it over an internal network only.
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createWriteStream, linkSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { Transform } from "node:stream";
import { basename, dirname, join, sep } from "node:path";
import { pipeline } from "node:stream/promises";
import { randomBytes, randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { AsyncLocalStorage } from "node:async_hooks";
import { bearerMatches, hasSymlinkComponent, insideRoot } from "./guard.js";
import { allowedUnderScope, scopeFromHeader, scopeRoot, type Scope } from "./confine.js";
import { sandboxArgv, sandboxArgvForDir, sandboxHint, type EgressSetup } from "./sandbox.js";
import { startEgressRelay } from "./egress.js";
import { execFileSync } from "node:child_process";
import { makeBranchBundle, repoGitDirOk, PUSH_BRANCH_OK } from "./git-bundle.js";
import { commitStaged, discardStaged, STAGE_MAX_AGE_MS, sweepStaging, type StageResult } from "./staging.js";
import { deleteWorkspaceFolder } from "./folder-delete.js";
import { copyWorkspaceFolder } from "./folder-copy.js";
import { renameWorkspaceFolder } from "./folder-rename.js";
import { callTool, listTools, startServer, stopServer, stopAll, MCP_SANDBOX_UNAVAILABLE } from "./mcp.js";
import { browserViaService } from "./browser-client.js";
import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/chord/context";
import { ExecutionError, FileError, type BinaryReader, type Result } from "@earendil-works/pi-durable/env";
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

// The write tool, with the BUG-09 symlink check the env's writeFile does not do (simplification report
// Phase 0): the env version creates parent directories and then writes, following symlinks in the path,
// so a directory swapped for a symlink between the path check in handleCall and the write could land the
// file outside the chat's folder. Refuse any write whose path has a symlinked component under the scope
// base (the same strictness uploads and staged commits already have), create the parents, then re-check
// (symlink components and the real parent directory) immediately before writing.
async function writeCheckedFile(hostPath: string, content: string | Uint8Array, ctx: Context): Promise<Result<void, unknown>> {
	const scope = requestScope.getStore();
	const base = scope ? scopeBase(scope) : ROOT;
	const denied = (): Result<void, unknown> => ({ ok: false, error: new FileError("permission_denied", `refusing to write through a symlinked path: ${hostPath}`, hostPath) });
	if (hasSymlinkComponent(base, hostPath)) return denied();
	try {
		mkdirSync(dirname(hostPath), { recursive: true });
	} catch (error) {
		return { ok: false, error: new FileError("unknown", String(error), hostPath, error instanceof Error ? error : undefined) };
	}
	if (hasSymlinkComponent(base, hostPath)) return denied();
	try {
		const realDir = realpathSync(dirname(hostPath));
		const realBase = realpathSync(base);
		if (realDir !== realBase && !realDir.startsWith(realBase + sep)) return denied();
	} catch {
		return denied();
	}
	if ((ctx as { abortSignal?: AbortSignal }).abortSignal?.aborted) {
		return { ok: false, error: new FileError("aborted", `write aborted: ${hostPath}`, hostPath) };
	}
	try {
		writeFileSync(hostPath, content);
		return { ok: true, value: undefined };
	} catch (error) {
		return { ok: false, error: error instanceof FileError ? error : new FileError("unknown", String(error), hostPath, error instanceof Error ? error : undefined) };
	}
}

// Methods the app may call on the environment. Anything else is refused.
const CALLS: Record<string, (...args: any[]) => Promise<Result<unknown, unknown>>> = {
	absolutePath: (p: string, ctx: Context) => env.absolutePath(p, ctx),
	joinPath: (parts: string[], ctx: Context) => env.joinPath(parts, ctx),
	canonicalPath: (p: string, ctx: Context) => env.canonicalPath(p, ctx),
	exists: (p: string, ctx: Context) => env.exists(p, ctx),
	fileInfo: (p: string, ctx: Context) => env.fileInfo(p, ctx),
	readTextFile: (p: string, ctx: Context) => env.readTextFile(p, ctx),
	writeFile: (p: string, content: string, ctx: Context) => writeCheckedFile(p, content, ctx),
	flushDir: (p: string, ctx: Context) => env.flushDir(p, ctx),
};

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
const PATH_METHODS = new Set(["absolutePath", "canonicalPath", "exists", "fileInfo", "readTextFile", "writeFile", "flushDir"]);

type Handle = { reader: BinaryReader; timer: NodeJS.Timeout };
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
	await h.reader.close(BACKGROUND_CONTEXT);
}

// Errors cross the wire as plain data; the app rebuilds FileError / ExecutionError from `code`.
function encodeError(e: unknown) {
	if (e instanceof FileError) return { kind: "file", code: e.code, message: e.message, path: e.path };
	if (e instanceof ExecutionError) return { kind: "exec", code: e.code, message: e.message, spillPath: e.spillPath };
	return { kind: "file", code: "unknown", message: String(e) };
}
function encodeResult<T>(r: Result<T, unknown>) {
	return r.ok ? { ok: true, value: encodeValue(r.value) } : { ok: false, error: encodeError(r.error) };
}
function encodeValue(v: unknown): unknown {
	if (v instanceof Uint8Array) return { $bytes: Buffer.from(v).toString("base64") };
	return v;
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

// Same naming as src/uploads.ts candidateName (the runner is a separate build, so the function is repeated here).
function candidateName(name: string, n: number): string {
	if (n === 1) return name;
	const dot = name.lastIndexOf(".");
	const stem = dot > 0 ? name.slice(0, dot) : name;
	const ext = dot > 0 ? name.slice(dot) : "";
	return `${stem}-${n}${ext}`;
}

// Streams one uploaded file to disk. x-upload-path is the wanted virtual path; x-upload-tries says how many names to try
// (name, name-2, name-3, ...). The body is written to a hidden temp file first, then hard-linked to the first free name,
// so an existing file is never overwritten and no part of a body is held in memory. No size limit is applied here.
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
	const host = toHost(path);
	// BUG-09: refuse a symlinked parent before creating anything through it.
	if (hasSymlinkComponent(ROOT, host)) {
		req.resume();
		return send(res, 400, { ok: false, error: `path is outside the workspace: ${String(path)}` });
	}
	const dir = dirname(host);
	const base = basename(host);
	const prefix = path.slice(0, path.length - base.length);
	mkdirSync(dir, { recursive: true });
	{ // BUG-09: after creating parents, confirm the real directory is still inside this chat's scope base.
		const scope = requestScope.getStore();
		const baseHost = scope ? scopeBase(scope) : ROOT;
		const realDir = realpathSync(dir);
		const realBase = realpathSync(baseHost);
		if (realDir !== realBase && !realDir.startsWith(realBase + "/")) {
			req.resume();
			return send(res, 400, { ok: false, error: `path is outside the workspace: ${String(path)}` });
		}
	}
	const tmp = join(dir, `.upload-${randomBytes(8).toString("hex")}`);
	// Clean up the temp file before replying, so a client that reads the reply can rely on nothing being left behind.
	let reply: { status: number; body: object } = { status: 500, body: { ok: false, error: "upload failed" } };
	try {
		// Counts the bytes as they arrive, so a body without a Content-Length is also capped at 1 GiB.
		let size = 0;
		const limit = new Transform({
			transform(chunk: Buffer, _encoding, callback) {
				size += chunk.length;
				if (size > UPLOAD_MAX_BYTES) callback(new Error("upload too large"));
				else callback(null, chunk);
			},
		});
		try {
			await pipeline(req, limit, createWriteStream(tmp, { flags: "wx" }));
		} catch (error) {
			if (size <= UPLOAD_MAX_BYTES) throw error;
			// BUG-15: record the 413 instead of sending it here, so the finally cleanup runs before the reply.
			reply = { status: 413, body: { ok: false, error: "file too large" } };
		}
		if (reply.status !== 413) {
			reply = { status: 409, body: { ok: false, error: "exists" } };
			for (let n = 1; n <= tries; n++) {
				const candidate = candidateName(base, n);
				try {
					linkSync(tmp, join(dir, candidate));
					reply = { status: 200, body: { ok: true, name: candidate, path: prefix + candidate } };
					break;
				} catch (error) {
					if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
				}
			}
		}
	} finally {
		rmSync(tmp, { force: true });
	}
	return send(res, reply.status, reply.body);
}

// Staged folder uploads (see runner/staging.ts). Paths are virtual (/workspace/...) like the other routes.
function stageReply(result: StageResult) {
	return result.ok ? { ok: true, name: result.name, path: result.path.replace(ROOT, VIRTUAL_ROOT) } : { ok: false, status: result.status, error: result.error };
}
function handleStageCommit(body: { staging?: unknown; dir?: unknown; name?: unknown }): StageResult {
	const staging = typeof body.staging === "string" ? body.staging : "";
	const dir = typeof body.dir === "string" ? body.dir : "";
	if (!staging.startsWith(VIRTUAL_ROOT + "/") || !insideWorkspace(staging) || !insideWorkspace(dir)) return { ok: false, status: 400, error: "path is outside the workspace" };
	return commitStaged(ROOT, toHost(staging), toHost(dir), typeof body.name === "string" ? body.name : "");
}
function handleStageDiscard(body: { path?: unknown }): StageResult {
	const path = typeof body.path === "string" ? body.path : "";
	if (!path.startsWith(VIRTUAL_ROOT + "/") || !insideWorkspace(path)) return { ok: false, status: 400, error: "path is outside the workspace" };
	return discardStaged(ROOT, toHost(path));
}
// Deletes one workspace folder and everything in it (runner/folder-delete.ts). No confinement scope applies here:
// the app only calls this after the person re-entered the app token, for a folder a chat uses.
function handleFolderDelete(body: { folder?: unknown }) {
	const result = deleteWorkspaceFolder(ROOT, body?.folder);
	return result.ok ? { ok: true } : { ok: false, status: result.status, error: result.error };
}
// Renames one workspace folder (runner/folder-rename.ts). Same scope note as delete: the app only calls this
// for a folder a chat uses, with a new name no chat uses, and a rename is reversible.
function handleFolderRename(body: { folder?: unknown; newFolder?: unknown }) {
	const result = renameWorkspaceFolder(ROOT, body?.folder, body?.newFolder);
	return result.ok ? { ok: true } : { ok: false, status: result.status, error: result.error };
}
// Copies one workspace folder to another (runner/folder-copy.ts). Same scope note as delete/rename: the app
// only calls this for a fork of a folderless chat, copying its private folder to the fork's private folder.
function handleFolderCopy(body: { folder?: unknown; newFolder?: unknown }) {
	const result = copyWorkspaceFolder(ROOT, body?.folder, body?.newFolder);
	return result.ok ? { ok: true } : { ok: false, status: result.status, error: result.error };
}

function send(res: ServerResponse, status: number, body: unknown) {
	res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
}

// Approval-gated push: a bundle of a branch (main or agent/<name>-<task>) for the app to check and, after approval, push.
// folder is the chat folder under the workspace ("" = the workspace root). Only a plain folder name is accepted,
// so the repo is always WORKSPACE/<folder>, never a path outside it.
const FOLDER_OK = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
async function handleGitBundle(body: { branch?: unknown; folder?: unknown }, res: ServerResponse) {
	if (typeof body?.branch !== "string" || !PUSH_BRANCH_OK.test(body.branch)) {
		return send(res, 400, { ok: false, error: "Only main or an agent/<name>-<task> branch can be pushed." });
	}
	const branch = body.branch;
	const folder = body.folder ?? "";
	if (typeof folder !== "string" || (folder !== "" && (!FOLDER_OK.test(folder) || folder.includes("..")))) {
		return send(res, 400, { ok: false, error: "Folder must be a plain folder name under the workspace." });
	}
	const repo = folder === "" ? ROOT : join(ROOT, folder);
	// Only a folder with its own .git directory is a repo; never fall back to a parent repository (BUG-03:
	// a .git file/symlink pointing elsewhere is refused by repoGitDirOk).
	if (!repoGitDirOk(repo)) {
		return send(res, 422, { ok: false, error: `Could not make a bundle: the workspace has no repository or no ${branch} branch.` });
	}
	// Phase 2: the bundle runs inside the sandbox (one execution path) and the bytes come back on stdout.
	// A root repo gets the orchestrator scope (whole workspace bound); a folder repo only its folder bound.
	if (!BWRAP_AVAILABLE) {
		return send(res, 503, { ok: false, error: "Could not make a bundle: the sandbox (bwrap) is not available in the runner." });
	}
	const scope: Scope = folder === "" ? { folder: "workspace", orchestrator: true } : { folder, orchestrator: false };
	const repoInside = folder === "" ? VIRTUAL_ROOT : `${VIRTUAL_ROOT}/${folder}`;
	const made = await makeBranchBundle(repoInside, branch, {
		argvFor: (program, args) => sandboxArgv(ROOT, scope, program, args, BWRAP_BIN, VIRTUAL_ROOT)!,
	}, repo);
	if (!made.ok) return send(res, made.status, { ok: false, error: made.error });
	res.writeHead(200, { "content-type": "application/octet-stream", "content-length": String(made.bytes.length) }).end(made.bytes);
}

async function handleCall(body: { method: string; args: unknown[] }) {
	if (typeof body.method !== "string" || !Object.hasOwn(CALLS, body.method)) {
		return { ok: false, error: { kind: "file", code: "not_supported", message: `unknown method ${String(body.method)}` } };
	}
	const fn = CALLS[body.method];
	const args = (Array.isArray(body.args) ? body.args : []).map(decodeValue);
	if (PATH_METHODS.has(body.method)) {
		if (typeof args[0] !== "string") return { ok: false, error: { kind: "file", code: "invalid", message: "path must be a string" } };
		if (!insideWorkspace(args[0])) return refusedOutside(args[0]);
		args[0] = toHost(args[0]);
	}
	return encodeResult(await fn(...args, BACKGROUND_CONTEXT));
}

async function handleOpenReader(body: { path: string; options?: { noFollow?: boolean } }) {
	if (!insideWorkspace(body.path)) return refusedOutside(String(body.path));
	const r = await env.openBinaryReader(toHost(body.path), body.options, BACKGROUND_CONTEXT);
	if (!r.ok) return { ok: false, error: encodeError(r.error) };
	const id = randomUUID();
	handles.set(id, { reader: r.value, timer: setTimeout(() => void closeHandle(id), HANDLE_IDLE_MS) });
	return { ok: true, value: { handle: id } };
}

async function handleReaderOp(body: { handle: string; op: string; args: any[] }) {
	const h = touch(body.handle);
	if (!h) return { ok: false, error: { kind: "file", code: "invalid", message: "unknown or expired reader handle" } };
	const args = body.args ?? [];
	switch (body.op) {
		case "info": return encodeResult(await h.reader.info(BACKGROUND_CONTEXT));
		case "read": return encodeResult(await h.reader.read(args[0], args[1], BACKGROUND_CONTEXT));
		case "scanLines": return encodeResult(await h.reader.scanLines(args[0], BACKGROUND_CONTEXT));
		case "close": await closeHandle(body.handle); return { ok: true, value: null };
		default: return { ok: false, error: { kind: "file", code: "not_supported", message: `unknown reader op ${body.op}` } };
	}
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
	const r = await runSandboxed(body.command, cwd, ctx, options as any, scope);
	res.end(JSON.stringify({ t: "done", result: r }) + "\n");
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
			const { tools } = await startServer({ name: body.name, command: body.command, args: body.args, env: body.env, internet: body.internet === true, timeoutMs: typeof body.timeoutMs === "number" ? body.timeoutMs : undefined, cwd: requested === undefined ? undefined : toHost(requested) }, ROOT, sandbox);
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
		if (url.pathname === "/v1/stage/commit") return send(res, 200, stageReply(handleStageCommit(await readBody(req))));
		if (url.pathname === "/v1/stage/discard") return send(res, 200, stageReply(handleStageDiscard(await readBody(req))));
		if (url.pathname === "/v1/folder/delete") return send(res, 200, handleFolderDelete(await readBody(req)));
		if (url.pathname === "/v1/folder/rename") return send(res, 200, handleFolderRename(await readBody(req)));
		if (url.pathname === "/v1/folder/copy") return send(res, 200, handleFolderCopy(await readBody(req)));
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

// Remove abandoned staging folders (a tab closed mid-upload) at start and then hourly.
sweepStaging(ROOT);
setInterval(() => sweepStaging(ROOT, Date.now(), STAGE_MAX_AGE_MS), 60 * 60 * 1000).unref();

// Stop MCP servers (child processes) when the runner is asked to stop.
for (const sig of ["SIGTERM", "SIGINT"] as const) process.on(sig, () => void stopAll().finally(() => process.exit(0)));
