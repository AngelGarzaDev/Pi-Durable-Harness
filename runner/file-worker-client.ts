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
	pending: Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>;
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
	child.stdout?.setEncoding("utf8");
	child.stdout?.on("data", (chunk: string) => {
		buffer += chunk;
		let nl: number;
		while ((nl = buffer.indexOf("\n")) >= 0) {
			const line = buffer.slice(0, nl);
			buffer = buffer.slice(nl + 1);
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
		for (const p of inst.pending.values()) p.reject(unavailable(`file worker failed to start: ${error.message}`));
		inst.pending.clear();
	});
	child.on("exit", (code) => {
		if (instances.get(key) === inst) instances.delete(key);
		if (inst.timer) clearTimeout(inst.timer);
		const tail = inst.stderr.trim().split("\n").slice(-3).join(" | ");
		for (const p of inst.pending.values()) p.reject(unavailable(`file worker exited (code ${code})${tail ? `: ${tail}` : ""}`));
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
		inst.pending.set(id, { resolve, reject });
		try {
			inst.child.stdin?.write(JSON.stringify({ id, op, ...body }) + "\n");
		} catch (error) {
			inst.pending.delete(id);
			reject(error instanceof Error ? error : new Error(String(error)));
		}
	});
}

export async function stopAllFileWorkers(): Promise<void> {
	await Promise.all([...instances.keys()].map(stopInstance));
}
