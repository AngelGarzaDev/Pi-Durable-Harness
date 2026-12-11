#!/usr/bin/env node
/**
 * avcd entry point (docs/AGENT-VCS.md T2.2/T2.3).
 *
 * `avcd setup` creates the dataset tree under AVC_ZFS_PARENT.
 * Bare `avcd` runs the HTTP daemon on the AVCD_SOCKET unix socket:
 * bearer-token auth (AVCD_TOKEN), JSON bodies up to 1 MB, errors as
 * `{error:{code,message}}` with status 400/401/404/409/500, one log
 * line per request on stdout. A lock file next to the socket enforces
 * a single instance; stale sockets/locks from dead processes are
 * taken over. The socket is chmod 0660 after listen.
 */
import {
  chmodSync,
  closeSync,
  existsSync,
  fsyncSync,
  openSync,
  readFileSync,
  realpathSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  readConfig,
  requireStore,
  requireWsMountRoot,
  requireZfsParent,
} from "../core/config.js";
import { AvcError, conflictError, formatAvcError, usageError } from "../core/errors.js";
import type { ManifestEntry } from "../core/manifest.js";
import {
  createAvcdWorkspace,
  checkpointWorkspace,
  createTestTree,
  createTestTreeFromManifest,
  deleteAvcdWorkspace,
  deleteTestTree,
  getAvcdWorkspace,
  listAvcdWorkspaces,
  setupDatasets,
  syncMain,
  type AvcdDeps,
} from "./ops.js";
import { Zfs } from "./zfs.js";

const MAX_BODY_BYTES = 1_000_000;

export interface AvcdServerOpts {
  deps: AvcdDeps;
  token: string | null;
  logger?: (line: string) => void;
}

export interface AvcdServerHandle {
  server: Server;
  readonly socketPath: string | null;
  readonly lockPath: string | null;
  listen(socketPath: string): Promise<void>;
  close(): Promise<void>;
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Lock paths currently held by this process (same-pid second instance guard). */
const heldLockPaths = new Set<string>();

/** Create the lock file (`<socket>.lock`, wx) holding our pid; returns its fd. */
function acquireDaemonLock(lockPath: string): number {
  const key = resolve(lockPath);
  if (heldLockPaths.has(key)) {
    throw conflictError(`avcd already running (lock ${lockPath})`, "daemon_running");
  }
  if (existsSync(lockPath)) {
    let pid = Number.NaN;
    try {
      pid = Number.parseInt(readFileSync(lockPath, "utf8").trim(), 10);
    } catch {
      pid = Number.NaN;
    }
    if (Number.isSafeInteger(pid) && pid > 0 && pid !== process.pid && pidAlive(pid)) {
      throw conflictError(
        `avcd already running (pid ${pid}, lock ${lockPath})`,
        "daemon_running",
      );
    }
    try {
      unlinkSync(lockPath); // stale lock from a dead process
    } catch {
      // raced removal; the wx create below still guards us
    }
  }
  const fd = openSync(lockPath, "wx");
  try {
    writeFileSync(fd, `${process.pid}\n`);
    fsyncSync(fd);
  } catch (err) {
    try {
      closeSync(fd);
    } catch {
      // already closed
    }
    try {
      unlinkSync(lockPath);
    } catch {
      // best effort
    }
    throw err;
  }
  heldLockPaths.add(key);
  return fd;
}

function releaseDaemonLock(lockPath: string, fd: number): void {
  heldLockPaths.delete(resolve(lockPath));
  try {
    closeSync(fd);
  } catch {
    // already closed
  }
  try {
    if (readFileSync(lockPath, "utf8").trim() === String(process.pid)) {
      unlinkSync(lockPath);
    }
  } catch {
    // lock file already gone
  }
}

function statusForError(err: AvcError): number {
  switch (err.exitCode) {
    case 1:
      return 400;
    case 2:
      return 404;
    case 3:
      return 409;
    default:
      return 500;
  }
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

function sendError(res: ServerResponse, status: number, code: string, message: string): void {
  sendJson(res, status, { error: { code, message } });
}

/** Drain a request body, enforcing the 1 MB limit (oversize bodies are discarded, then rejected). */
function readBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolvePromise, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let tooLarge = false;
    req.on("data", (chunk: Buffer) => {
      if (tooLarge) return;
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        tooLarge = true;
        chunks.length = 0;
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (tooLarge) {
        reject(usageError(`request body too large (limit ${MAX_BODY_BYTES} bytes)`));
      } else {
        resolvePromise(Buffer.concat(chunks));
      }
    });
    req.on("error", reject);
  });
}

interface RouteResult {
  status: number;
  body: unknown;
}

function parseJsonBody(text: string): Record<string, unknown> {
  if (text.trim() === "") return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    throw usageError("invalid JSON body");
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw usageError("JSON body must be an object");
  }
  return parsed as Record<string, unknown>;
}

async function route(
  deps: AvcdDeps,
  method: string,
  pathname: string,
  bodyText: string,
): Promise<RouteResult> {
  const segments = pathname
    .split("/")
    .filter((s) => s !== "")
    .map((s) => {
      try {
        return decodeURIComponent(s);
      } catch {
        return s;
      }
    });

  if (method === "GET" && pathname === "/health") {
    return { status: 200, body: { ok: true, parent: deps.parent } };
  }
  if (method === "POST" && pathname === "/main/sync") {
    const result = await syncMain(deps);
    return { status: 200, body: { ok: true, ...result } };
  }
  if (method === "POST" && pathname === "/workspaces") {
    const body = parseJsonBody(bodyText);
    const name = body.name;
    const actor = body.actor;
    if (typeof name !== "string" || name === "" || typeof actor !== "string" || actor === "") {
      throw usageError("POST /workspaces requires JSON {name, actor}");
    }
    const result = await createAvcdWorkspace(deps, { name, actor });
    return { status: 200, body: result };
  }
  if (method === "GET" && pathname === "/workspaces") {
    return { status: 200, body: { workspaces: await listAvcdWorkspaces(deps) } };
  }
  if (segments[0] === "workspaces" && segments.length === 2 && method === "GET") {
    return { status: 200, body: await getAvcdWorkspace(deps, segments[1] as string) };
  }
  if (segments[0] === "workspaces" && segments.length === 2 && method === "DELETE") {
    return { status: 200, body: await deleteAvcdWorkspace(deps, segments[1] as string) };
  }
  if (segments[0] === "workspaces" && segments.length === 3 && segments[2] === "checkpoint" && method === "POST") {
    return { status: 200, body: await checkpointWorkspace(deps, segments[1] as string) };
  }
  if (method === "POST" && pathname === "/test-trees") {
    const body = parseJsonBody(bodyText);
    if (typeof body.manifestHash === "string") {
      const result = await createTestTreeFromManifest(deps, body.manifestHash);
      return { status: 200, body: result };
    }
    const entries = body.entries;
    if (!Array.isArray(entries)) {
      throw usageError("POST /test-trees requires JSON {manifestHash} or {entries: [...]}");
    }
    for (const entry of entries as unknown[]) {
      if (
        entry === null ||
        typeof entry !== "object" ||
        typeof (entry as ManifestEntry).path !== "string" ||
        typeof (entry as ManifestEntry).mode !== "string" ||
        typeof (entry as ManifestEntry).hash !== "string"
      ) {
        throw usageError("each test-tree entry needs string path, mode and hash");
      }
    }
    const result = await createTestTree(deps, entries as ManifestEntry[]);
    return { status: 200, body: result };
  }
  if (segments[0] === "test-trees" && segments.length === 2 && method === "DELETE") {
    return { status: 200, body: await deleteTestTree(deps, segments[1] as string) };
  }
  throw usageUnknown(method, pathname);
}

function usageUnknown(method: string, pathname: string): AvcError {
  return new AvcError("not_found", 2, `unknown route ${method} ${pathname}`);
}

export function createAvcdServer(opts: AvcdServerOpts): AvcdServerHandle {
  const logger =
    opts.logger ??
    ((line: string) => {
      console.log(line);
    });
  let socketPath: string | null = null;
  let lockPath: string | null = null;
  let lockFd: number | null = null;

  const server = createServer((req, res) => {
    void handle(req, res);
  });

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const method = req.method ?? "GET";
    let pathname = "/";
    try {
      pathname = new URL(req.url ?? "/", "http://avcd").pathname;
    } catch {
      pathname = req.url ?? "/";
    }
    let status = 500;
    try {
      const auth = req.headers.authorization;
      if (opts.token === null || opts.token === "" || auth !== `Bearer ${opts.token}`) {
        status = 401;
        sendError(res, 401, "unauthorized", "missing or invalid bearer token");
        return;
      }
      let bodyText = "";
      if (method === "POST" || method === "PUT" || method === "PATCH") {
        bodyText = (await readBody(req)).toString("utf8");
      }
      const routed = await route(opts.deps, method, pathname, bodyText);
      status = routed.status;
      sendJson(res, status, routed.body);
    } catch (err) {
      if (err instanceof AvcError) {
        status = statusForError(err);
        sendError(res, status, err.code, err.message);
      } else {
        status = 500;
        sendError(res, 500, "internal", err instanceof Error ? err.message : String(err));
      }
    } finally {
      logger(`${method} ${pathname} ${status}`);
    }
  }

  const handleApi: AvcdServerHandle = {
    server,
    get socketPath(): string | null {
      return socketPath;
    },
    get lockPath(): string | null {
      return lockPath;
    },
    async listen(path: string): Promise<void> {
      if (socketPath !== null) throw usageError("avcd server already listening");
      const lp = `${path}.lock`;
      const fd = acquireDaemonLock(lp);
      lockPath = lp;
      lockFd = fd;
      socketPath = path;
      try {
        if (existsSync(path)) unlinkSync(path); // stale socket
        await new Promise<void>((resolve, reject) => {
          const onError = (err: Error): void => {
            server.off("listening", onOk);
            reject(err);
          };
          const onOk = (): void => {
            server.off("error", onError);
            resolve();
          };
          server.once("error", onError);
          server.once("listening", onOk);
          server.listen(path);
        });
        chmodSync(path, 0o660);
      } catch (err) {
        releaseDaemonLock(lp, fd);
        lockPath = null;
        lockFd = null;
        socketPath = null;
        throw err;
      }
    },
    async close(): Promise<void> {
      if (server.listening) {
        await new Promise<void>((resolve) => {
          server.close(() => resolve());
        });
      }
      if (socketPath !== null && existsSync(socketPath)) {
        try {
          unlinkSync(socketPath);
        } catch {
          // already gone
        }
      }
      if (lockPath !== null && lockFd !== null) releaseDaemonLock(lockPath, lockFd);
      socketPath = null;
      lockPath = null;
      lockFd = null;
    },
  };
  return handleApi;
}

async function main(): Promise<number> {
  const command = process.argv[2];
  const cfg = readConfig();

  if (command === "setup") {
    const storeDir = requireStore(cfg);
    const parent = requireZfsParent(cfg);
    const deps: AvcdDeps = {
      storeDir,
      zfs: new Zfs(parent, { bin: cfg.zfsBin, mountBin: cfg.zfsMountBin }),
      parent,
      wsMountRoot: cfg.wsMountRoot ?? "",
    };
    const result = await setupDatasets(deps);
    console.log(
      `avcd setup: parent=${result.parent} store=${result.storeDataset} ` +
        `main=${result.mainDataset} ws=${result.wsDataset} test=${result.testDataset}`,
    );
    return 0;
  }

  if (command !== undefined) {
    throw usageError(
      `unknown avcd command ${JSON.stringify(command)} (expected "setup" or no arguments)`,
    );
  }

  const storeDir = requireStore(cfg);
  const parent = requireZfsParent(cfg);
  const wsMountRoot = requireWsMountRoot(cfg);
  if (cfg.avcdSocket === null) {
    throw usageError("AVCD_SOCKET is not set (unix socket path avcd listens on)");
  }
  if (cfg.avcdToken === null || cfg.avcdToken === "") {
    throw usageError("AVCD_TOKEN is not set (shared bearer token for avcd)");
  }
  const deps: AvcdDeps = {
    storeDir,
    zfs: new Zfs(parent, { bin: cfg.zfsBin, mountBin: cfg.zfsMountBin }),
    parent,
    wsMountRoot,
  };
  const handle = createAvcdServer({ deps, token: cfg.avcdToken });
  await handle.listen(cfg.avcdSocket);
  console.log(`avcd listening on ${cfg.avcdSocket} (parent ${parent})`);
  await new Promise<void>((resolve) => {
    const shutdown = (): void => resolve();
    process.once("SIGINT", shutdown);
    process.once("SIGTERM", shutdown);
  });
  await handle.close();
  return 0;
}

/** True when this module is the process entry point (not imported, e.g. by tests). */
function isMainModule(): boolean {
  const entry = process.argv[1];
  if (entry === undefined) return false;
  const self = fileURLToPath(import.meta.url);
  try {
    return realpathSync(resolve(entry)) === realpathSync(self);
  } catch {
    return resolve(entry) === resolve(self);
  }
}

if (isMainModule()) {
  main().then(
    (code) => {
      process.exit(code);
    },
    (err: unknown) => {
      if (err instanceof AvcError) {
        console.error(formatAvcError(err));
        process.exit(err.exitCode);
      }
      console.error(`avcd: internal: ${err instanceof Error ? err.message : String(err)}`);
      process.exit(5);
    },
  );
}
