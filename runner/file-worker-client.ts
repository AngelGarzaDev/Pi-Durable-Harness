// Client for the in-sandbox file worker (runner/file-worker.ts, simplification report Phase 5). One worker
// instance per (host bind dir, in-sandbox mount) pair — a confined chat's folder bound at /workspace/<folder>,
// or the whole workspace at /workspace for an orchestrator/scopeless request — started on first use inside
// bubblewrap with a minimal environment, stopped after an idle period. The runner forwards file requests here
// and never opens workspace files itself. When bubblewrap is unavailable the worker cannot start and calls are
// refused (fail closed, like exec): there is no unsandboxed fallback.
import { spawn, type ChildProcess } from "node:child_process";
import { lstatSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { sandboxArgvForDir } from "./sandbox.js";

export type FileWorkerBind = { bindDir: string; mount: string };
export const FILE_WORKER_IDLE_MS = 120_000;
const MAX_STDERR = 16 * 1024;
// Liveness bounds for one call: a wedged worker (e.g. reading a FIFO) must not hold every later file op
// for its bind hostage forever, and a huge read must not grow the reply buffer without limit in the runner.
// Defaults are generous (minutes / 128MiB) so legitimate large uploads and reads are untouched; both can
// be tightened with env overrides (used by tests). On breach the worker is killed and its pending calls
// reject; the next call starts a fresh worker.
export const FILE_WORKER_DEFAULT_CALL_TIMEOUT_MS = 300_000;
export const FILE_WORKER_DEFAULT_MAX_REPLY_BYTES = 128 * 1024 * 1024;
export function fileWorkerCallTimeoutMs(): number {
	const raw = Number(process.env.PDW_FILE_WORKER_TIMEOUT_MS);
	return Number.isFinite(raw) && raw > 0 ? raw : FILE_WORKER_DEFAULT_CALL_TIMEOUT_MS;
}
export function fileWorkerMaxReplyBytes(): number {
	const raw = Number(process.env.PDW_FILE_WORKER_MAX_REPLY_BYTES);
	return Number.isFinite(raw) && raw > 0 ? raw : FILE_WORKER_DEFAULT_MAX_REPLY_BYTES;
}
function codedError(message: string, code: string): Error & { code?: string } {
	const e = new Error(message) as Error & { code?: string };
	e.code = code;
	return e;
}

const runnerDir = dirname(fileURLToPath(import.meta.url));
const appRoot = dirname(runnerDir);
const WORKER_TS = join(runnerDir, "file-worker.ts");
const TSX_LOADER = join(appRoot, "node_modules", "tsx", "dist", "loader.mjs");

let config: { bwrap: string; root: string; available: boolean } | undefined;
export function configureFileWorkers(next: { bwrap: string; root: string; available: boolean }): void {
	config = next;
}

function isRealDir(path: string): boolean {
	try {
		return lstatSync(path).isDirectory();
	} catch {
		return false;
	}
}
function isRealFile(path: string): boolean {
	try {
		return lstatSync(path).isFile();
	} catch {
		return false;
	}
}

// Read-only binds the worker needs inside the sandbox: its own sources, shared/ (runner modules re-export
// from ../shared/, so the worker's import graph leaves runnerDir), the installed packages (tsx loader and
// pi-durable), node's install dir, and the root package.json — without that file in view tsx cannot see
// `"type": "module"` and falls back to a CJS transform, which then cannot resolve import-only package
// exports (e.g. @earendil-works/chord/context) and the worker exits on startup. Same-path binds, like the
// MCP servers' NODE_RO.
function nodeInstallDir(): string {
	try {
		return dirname(realpathSync(process.execPath));
	} catch {
		return dirname(process.execPath);
	}
}
const EXTRA_RO = [
	...new Set([runnerDir, join(appRoot, "shared"), join(appRoot, "node_modules"), nodeInstallDir()]),
].filter((d) => isAbsolute(d) && d !== "/" && isRealDir(d));
const PACKAGE_JSON = join(appRoot, "package.json");
if (isRealFile(PACKAGE_JSON)) EXTRA_RO.push(PACKAGE_JSON);

type Instance = {
	child: ChildProcess;
	key: string;
	pending: Map<number, { resolve: (v: any) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>;
	nextId: number;
	timer?: NodeJS.Timeout;
	stderr: string;
};
const instances = new Map<string, Instance>();

function unavailable(message: string): Error & { code?: string } {
	const e = new Error(message) as Error & { code?: string };
	e.code = "sandbox_unavailable";
	return e;
}

function bindKeyOf(bind: FileWorkerBind): string {
	return `${bind.bindDir}@${bind.mount}`;
}

function touch(inst: Instance): void {
	if (inst.timer) clearTimeout(inst.timer);
	inst.timer = setTimeout(() => void stopInstance(inst.key), FILE_WORKER_IDLE_MS);
	inst.timer.unref?.();
}

// Kill a wedged/oversized worker and reject every pending call with `error`; the map entry goes away so
// the next call spawns a fresh worker. SIGKILL because a worker blocked in a read may never run a handler.
function failInstance(inst: Instance, error: Error): void {
	if (instances.get(inst.key) === inst) instances.delete(inst.key);
	if (inst.timer) clearTimeout(inst.timer);
	for (const p of inst.pending.values()) {
		clearTimeout(p.timer);
		p.reject(error);
	}
	inst.pending.clear();
	try { inst.child.kill("SIGKILL"); } catch { /* already gone */ }
}

async function stopInstance(key: string): Promise<void> {
	const inst = instances.get(key);
	if (!inst) return;
	instances.delete(key);
	if (inst.timer) clearTimeout(inst.timer);
	inst.child.kill("SIGTERM");
	setTimeout(() => { try { inst.child.kill("SIGKILL"); } catch { /* already gone */ } }, 2000).unref?.();
}

function ensureInstance(bind: FileWorkerBind): Instance {
	const key = bindKeyOf(bind);
	if (!config) throw unavailable("file worker is not configured");
	if (!config.available) throw unavailable("file operations unavailable: the sandbox (bwrap) is not available in the runner");
	const existing = instances.get(key);
	if (existing && !existing.child.killed && existing.child.exitCode === null) return existing;
	const argv = sandboxArgvForDir(bind.bindDir, process.execPath, ["--import", TSX_LOADER, WORKER_TS], config.bwrap, bind.mount, undefined, bind.mount, EXTRA_RO);
	const [bwrapBin, ...bwrapArgs] = argv;
	const child = spawn(bwrapBin!, bwrapArgs, {
		cwd: config.root,
		env: { PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin", HOME: bind.mount, PDW_WORKER_MOUNT: bind.mount },
		stdio: ["pipe", "pipe", "pipe"],
	});
	const inst: Instance = { child, key, pending: new Map(), nextId: 1, stderr: "" };
	instances.set(key, inst);
	let buffer = "";
	// Track the pending bytes separately: string length counts UTF-16 units,
	// which undercounts multibyte characters against the byte cap.
	let bufferBytes = 0;
	child.stdout?.setEncoding("utf8");
	child.stdout?.on("data", (chunk: string) => {
		touch(inst);
		buffer += chunk;
		bufferBytes += Buffer.byteLength(chunk, "utf8");
		const cap = fileWorkerMaxReplyBytes();
		if (bufferBytes > cap) {
			const firstNl = buffer.indexOf("\n");
			const firstLineBytes = firstNl === -1 ? bufferBytes : Buffer.byteLength(buffer.slice(0, firstNl), "utf8");
			if (firstLineBytes > cap) {
				failInstance(inst, codedError(`file worker reply exceeded ${cap} bytes`, "reply_too_large"));
				return;
			}
		}
		let nl: number;
		while ((nl = buffer.indexOf("\n")) >= 0) {
			const line = buffer.slice(0, nl);
			buffer = buffer.slice(nl + 1);
			bufferBytes -= Buffer.byteLength(line, "utf8") + 1;
			if (!line.trim()) continue;
			let resp: any;
			try {
				resp = JSON.parse(line);
			} catch {
				continue;
			}
			const pending = inst.pending.get(resp.id);
			if (pending) {
				inst.pending.delete(resp.id);
				clearTimeout(pending.timer);
				pending.resolve(resp);
			}
		}
	});
	child.stderr?.setEncoding("utf8");
	child.stderr?.on("data", (chunk: string) => {
		inst.stderr = (inst.stderr + chunk).slice(-MAX_STDERR);
	});
	child.stdin?.on("error", () => { /* surfaced via exit */ });
	child.on("error", (error) => {
		if (instances.get(key) === inst) instances.delete(key);
		for (const p of inst.pending.values()) { clearTimeout(p.timer); p.reject(unavailable(`file worker failed to start: ${error.message}`)); }
		inst.pending.clear();
	});
	child.on("exit", (code) => {
		if (instances.get(key) === inst) instances.delete(key);
		if (inst.timer) clearTimeout(inst.timer);
		const tail = inst.stderr.trim().split("\n").slice(-3).join(" | ");
		for (const p of inst.pending.values()) { clearTimeout(p.timer); p.reject(unavailable(`file worker exited (code ${code})${tail ? `: ${tail}` : ""}`)); }
		inst.pending.clear();
	});
	touch(inst);
	return inst;
}

function encodeArg(v: unknown): unknown {
	if (v instanceof Uint8Array) return { $bytes: Buffer.from(v).toString("base64") };
	return v;
}

export async function callFileWorker(bind: FileWorkerBind, op: string, payload: Record<string, unknown> = {}): Promise<any> {
	const inst = ensureInstance(bind);
	touch(inst);
	const id = inst.nextId++;
	const body: Record<string, unknown> = { ...payload };
	if (Array.isArray(body.args)) body.args = body.args.map(encodeArg);
	return new Promise<any>((resolve, reject) => {
		const timeoutMs = fileWorkerCallTimeoutMs();
		const timer = setTimeout(() => {
			failInstance(inst, codedError(`file worker call timed out after ${timeoutMs}ms (op ${op}); worker restarted`, "worker_timeout"));
		}, timeoutMs);
		timer.unref?.();
		inst.pending.set(id, { resolve, reject, timer });
		try {
			inst.child.stdin?.write(JSON.stringify({ id, op, ...body }) + "\n");
		} catch (error) {
			inst.pending.delete(id);
			clearTimeout(timer);
			reject(error instanceof Error ? error : new Error(String(error)));
		}
	});
}

export async function stopAllFileWorkers(): Promise<void> {
	await Promise.all([...instances.keys()].map(stopInstance));
}
