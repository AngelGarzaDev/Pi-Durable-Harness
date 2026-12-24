// File worker: runs INSIDE each chat's bubblewrap sandbox (started by runner/file-worker-client.ts on first
// use, stopped when idle) and does the chat's file operations there. The runner process itself never opens a
// workspace file for a chat (simplification report Phase 5): it forwards NDJSON requests over this worker's
// stdio and returns the replies. The only workspace path that exists in here is the chat's bound folder
// (confined) or the whole workspace (orchestrator/scopeless), mounted at PDW_WORKER_MOUNT — which is also the
// virtual path the app uses (/workspace/<folder> or /workspace), so virtual paths and in-sandbox paths coincide.
// Protocol: one JSON object per line in each direction. Request {id, op, ...}; reply {id, ...} where call and
// reader ops reply with the usual encoded Result ({ok:true,value}|{ok:false,error:{kind,code,message,path}},
// Uint8Array values as {$bytes: base64}), stage/folder ops reply with their plain result objects, and upload ops
// with {status, body} shapes mirroring the old in-process upload handler.
import { appendFileSync, linkSync, lstatSync, mkdirSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import { randomBytes, randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { ExecutionError, FileError, type BinaryReader, type Result } from "@earendil-works/pi-durable/env";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { hasSymlinkComponent } from "./guard.js";
import { commitStaged, discardStaged, sweepStaging, sweepUploadTemps, UPLOAD_TMP_MAX_AGE_MS } from "./staging.js";
import { deleteWorkspaceFolder } from "./folders/delete.js";
import { renameWorkspaceFolder } from "./folders/rename.js";
import { adoptPrivateFolders } from "./folders/adopt.js";
import { repoDirOk } from "./git-bundle.js";

const MOUNT = process.env.PDW_WORKER_MOUNT ?? "/workspace";
const CTX = BACKGROUND_CONTEXT;
const UPLOAD_MAX_BYTES = 1024 * 1024 * 1024;
const env = new NodeExecutionEnv({ cwd: MOUNT });
const readers = new Map<string, BinaryReader>();
const uploads = new Map<string, { tmp: string; dir: string; base: string; prefix: string; tries: number; size: number }>();

// Errors cross the wire as plain data; encode/decode match runner/server.ts (the app rebuilds FileError).
function encodeError(e: unknown) {
	if (e instanceof FileError) return { kind: "file", code: e.code, message: e.message, path: e.path };
	if (e instanceof ExecutionError) return { kind: "exec", code: e.code, message: e.message, spillPath: e.spillPath };
	return { kind: "file", code: "unknown", message: String(e) };
}
function encodeValue(v: unknown): unknown {
	if (v instanceof Uint8Array) return { $bytes: Buffer.from(v).toString("base64") };
	return v;
}
function encodeResult<T>(r: Result<T, unknown>) {
	return r.ok ? { ok: true, value: encodeValue(r.value) } : { ok: false, error: encodeError(r.error) };
}
function decodeValue(v: unknown): unknown {
	if (v && typeof v === "object" && "$bytes" in v) return new Uint8Array(Buffer.from((v as { $bytes: string }).$bytes, "base64"));
	return v;
}

// The BUG-09 checked write, enforced here (inside the sandbox) instead of by the runner process: refuse a
// symlinked component under the mount, create parents, re-check components and the real parent, then write.
async function checkedWrite(path: string, content: string | Uint8Array, aborted = false): Promise<Result<void, unknown>> {
	const denied = (): Result<void, unknown> => ({ ok: false, error: new FileError("permission_denied", `refusing to write through a symlinked path: ${path}`, path) });
	if (hasSymlinkComponent(MOUNT, path)) return denied();
	try {
		mkdirSync(dirname(path), { recursive: true });
	} catch (error) {
		return { ok: false, error: new FileError("unknown", String(error), path, error instanceof Error ? error : undefined) };
	}
	if (hasSymlinkComponent(MOUNT, path)) return denied();
	try {
		const realDir = realpathSync(dirname(path));
		const realBase = realpathSync(MOUNT);
		if (realDir !== realBase && !realDir.startsWith(realBase + sep)) return denied();
	} catch {
		return denied();
	}
	if (aborted) return { ok: false, error: new FileError("aborted", `write aborted: ${path}`, path) };
	try {
		writeFileSync(path, content);
		return { ok: true, value: undefined };
	} catch (error) {
		return { ok: false, error: error instanceof FileError ? error : new FileError("unknown", String(error), path, error instanceof Error ? error : undefined) };
	}
}

const BROWSE_LIST_CAP = 1000;

type BrowseEntry = { name: string; path: string; kind: "file" | "directory" | "symlink"; size: number; mtimeMs: number };

// FOLDER-FILES checked listing, enforced here (inside the sandbox) like checkedWrite: refuse any path
// with a symlinked component under the mount (hasSymlinkComponent is also true outside the mount),
// re-check after statting the directory, hide dotfiles (.staging/, .upload-* temps, .git), and never
// follow entry symlinks (lstat only; symlink entries come back as inert "symlink" rows).
function checkedList(path: unknown): Result<BrowseEntry[], unknown> {
	const denied = (): Result<BrowseEntry[], unknown> => ({ ok: false, error: new FileError("permission_denied", "refusing to list through a symlinked path: " + String(path), typeof path === "string" ? path : undefined) });
	if (typeof path !== "string" || path === "") return { ok: false, error: new FileError("invalid", "listDir needs a path", typeof path === "string" ? path : undefined) };
	const abs = resolve(MOUNT, path);
	if (hasSymlinkComponent(MOUNT, abs)) return denied();
	let st: ReturnType<typeof lstatSync>;
	try {
		st = lstatSync(abs);
	} catch {
		return { ok: false, error: new FileError("not_found", "no such directory: " + path, path) };
	}
	if (!st.isDirectory()) return { ok: false, error: new FileError("not_directory", "not a directory: " + path, path) };
	if (hasSymlinkComponent(MOUNT, abs)) return denied();
	let names: string[];
	try {
		names = readdirSync(abs);
	} catch (e) {
		return { ok: false, error: new FileError("unknown", String(e), path) };
	}
	const rank = (k: BrowseEntry["kind"]) => (k === "directory" ? 0 : k === "file" ? 1 : 2);
	const entries: BrowseEntry[] = [];
	for (const name of names) {
		if (name.startsWith(".")) continue;
		let lst: ReturnType<typeof lstatSync>;
		try {
			lst = lstatSync(join(abs, name));
		} catch {
			continue;
		}
		const kind = lst.isSymbolicLink() ? "symlink" : lst.isDirectory() ? "directory" : lst.isFile() ? "file" : undefined;
		if (kind === undefined) continue;
		entries.push({ name, path: join(abs, name), kind, size: kind === "file" ? lst.size : 0, mtimeMs: lst.mtimeMs });
	}
	entries.sort((a, b) => rank(a.kind) - rank(b.kind) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
	return { ok: true, value: entries.slice(0, BROWSE_LIST_CAP) };
}

function candidateName(name: string, n: number): string {
	if (n === 1) return name;
	const dot = name.lastIndexOf(".");
	const stem = dot > 0 ? name.slice(0, dot) : name;
	const ext = dot > 0 ? name.slice(dot) : "";
	return `${stem}-${n}${ext}`;
}

async function dispatch(req: any): Promise<any> {
	switch (req.op) {
		case "call": {
			const args = (Array.isArray(req.args) ? req.args : []).map(decodeValue);
			switch (req.method) {
				case "absolutePath": return encodeResult(await env.absolutePath(args[0], CTX));
				case "joinPath": return encodeResult(await env.joinPath(args[0], CTX));
				case "canonicalPath": return encodeResult(await env.canonicalPath(args[0], CTX));
				case "exists": return encodeResult(await env.exists(args[0], CTX));
				case "fileInfo": return encodeResult(await env.fileInfo(args[0], CTX));
				case "readTextFile": return encodeResult(await env.readTextFile(args[0], CTX));
				case "writeFile": return encodeResult(await checkedWrite(args[0], args[1], req.aborted === true));
				case "flushDir": return encodeResult(await env.flushDir(args[0], CTX));
					case "listDir": return encodeResult(checkedList(args[0]));
				default: return { ok: false, error: { kind: "file", code: "not_supported", message: `unknown method ${String(req.method)}` } };
			}
		}
		case "readerOpen": {
			// FOLDER-FILES downloads: noFollow means NO symlinked component anywhere in the path, not just
			// the final one (the library noFollow covers only the final component). Readers opened without
			// noFollow (agent tools) keep their previous behaviour.
			if (req.options?.noFollow === true && typeof req.path === "string" && hasSymlinkComponent(MOUNT, req.path)) {
				return { ok: false, error: { kind: "file", code: "permission_denied", message: "refusing to read through a symlinked path: " + req.path, path: req.path } };
			}
			const r = await env.openBinaryReader(req.path, req.options, CTX);
			if (!r.ok) return encodeResult(r);
			const id = randomUUID();
			readers.set(id, r.value);
			return { ok: true, value: { handle: id } };
		}
		case "readerOp": {
			const reader = readers.get(req.handle);
			if (!reader) return { ok: false, error: { kind: "file", code: "invalid", message: "unknown or expired reader handle" } };
			const args = Array.isArray(req.args) ? req.args : [];
			switch (req.op2 ?? req.readerOp) {
				case "info": return encodeResult(await reader.info(CTX));
				case "read": return encodeResult(await reader.read(args[0], args[1], CTX));
				case "scanLines": return encodeResult(await reader.scanLines(args[0], CTX));
				case "close": readers.delete(req.handle); await reader.close(CTX); return { ok: true, value: null };
				default: return { ok: false, error: { kind: "file", code: "not_supported", message: `unknown reader op ${String(req.readerOp)}` } };
			}
		}
		case "stageCommit": return commitStaged(MOUNT, req.staging, req.dir, req.name);
		case "stageDiscard": return discardStaged(MOUNT, req.path);
		case "folderDelete": return deleteWorkspaceFolder(MOUNT, req.folder);
		case "folderRename": return renameWorkspaceFolder(MOUNT, req.folder, req.newFolder);
		case "folderAdoptAll": return adoptPrivateFolders(MOUNT, req.ids);
		case "repoOk": return { ok: repoDirOk(MOUNT, req.directory) };
		case "sweep": {
			// Staging folders plus orphan .upload-* temps (worker crashed/idled out mid-upload, bug 14). The
			// upload threshold defaults to UPLOAD_TMP_MAX_AGE_MS; the runner passes it explicitly.
			const now = Date.now();
			return { removed: sweepStaging(MOUNT, now, req.maxAgeMs) + sweepUploadTemps(MOUNT, now, req.uploadMaxAgeMs ?? UPLOAD_TMP_MAX_AGE_MS) };
		}
		case "uploadBegin": {
			const path = String(req.path);
			const dir = dirname(path);
			const base = basename(path);
			if (hasSymlinkComponent(MOUNT, path)) {
				return { status: 400, body: { ok: false, error: `path is outside the workspace: ${path}` } };
			}
			try {
				mkdirSync(dir, { recursive: true });
				const realDir = realpathSync(dir);
				const realBase = realpathSync(MOUNT);
				if (realDir !== realBase && !realDir.startsWith(realBase + sep)) {
					return { status: 400, body: { ok: false, error: `path is outside the workspace: ${path}` } };
				}
			} catch {
				return { status: 500, body: { ok: false, error: "upload failed" } };
			}
			const tmp = join(dir, `.upload-${randomBytes(8).toString("hex")}`);
			const uploadId = randomUUID();
			uploads.set(uploadId, { tmp, dir, base, prefix: path.slice(0, path.length - base.length), tries: req.tries, size: 0 });
			return { status: 200, uploadId };
		}
		case "uploadChunk": {
			const u = uploads.get(req.uploadId);
			if (!u) return { status: 404, body: { ok: false, error: "unknown upload" } };
			const buf = Buffer.from(String(req.dataB64 ?? ""), "base64");
			u.size += buf.length;
			if (u.size > UPLOAD_MAX_BYTES) return { tooLarge: true };
			appendFileSync(u.tmp, buf);
			return { ok: true, size: u.size };
		}
		case "uploadEnd": {
			const u = uploads.get(req.uploadId);
			if (!u) return { status: 404, body: { ok: false, error: "unknown upload" } };
			uploads.delete(req.uploadId);
			let reply: { status: number; body: any } = { status: 409, body: { ok: false, error: "exists" } };
			try {
				for (let n = 1; n <= u.tries; n++) {
					const candidate = candidateName(u.base, n);
					try {
						linkSync(u.tmp, join(u.dir, candidate));
						reply = { status: 200, body: { ok: true, name: candidate, path: u.prefix + candidate } };
						break;
					} catch (error) {
						if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
					}
				}
			} catch {
				reply = { status: 500, body: { ok: false, error: "upload failed" } };
			} finally {
				rmSync(u.tmp, { force: true });
			}
			return reply;
		}
		case "uploadAbort": {
			const u = uploads.get(req.uploadId);
			if (u) {
				uploads.delete(req.uploadId);
				rmSync(u.tmp, { force: true });
			}
			return { ok: true };
		}
		default:
			return { ok: false, error: { kind: "file", code: "not_supported", message: `unknown worker op ${String(req.op)}` } };
	}
}

const isMain = !!process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
	void main().catch((error) => {
		process.stderr.write(`file worker failed: ${String(error)}\n`);
		process.exit(1);
	});
}

async function main(): Promise<void> {
	const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
	for await (const line of rl) {
		if (!line.trim()) continue;
		let req: any;
		try {
			req = JSON.parse(line);
		} catch {
			continue;
		}
		let resp: any;
		try {
			resp = { id: req.id, ...(await dispatch(req)) };
		} catch (error) {
			resp = { id: req?.id, ok: false, error: encodeError(error) };
		}
		process.stdout.write(JSON.stringify(resp) + "\n");
	}
}
