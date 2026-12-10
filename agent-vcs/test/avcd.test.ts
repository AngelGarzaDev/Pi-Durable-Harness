import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { request, type IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createAvcdServer, type AvcdServerHandle } from "../src/daemon/main.js";
import type { AvcdDeps } from "../src/daemon/ops.js";
import { FakeZfs } from "./fakes.js";

const PARENT = "faststore/avc";
const TOKEN = "test-token";

let root: string;
let deps: AvcdDeps;
let server: AvcdServerHandle;
let socket: string;
let logs: string[];

interface HttpResult {
  status: number;
  json: { error?: { code: string; message: string }; [key: string]: unknown } | null;
}

function httpRequest(
  socketPath: string,
  opts: { method?: string; path: string; token?: string; body?: string },
): Promise<HttpResult> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = {};
    if (opts.token !== undefined) headers.authorization = `Bearer ${opts.token}`;
    const req = request(
      { socketPath, method: opts.method ?? "GET", path: opts.path, headers },
      (res: IncomingMessage) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          let json: HttpResult["json"] = null;
          try {
            json = JSON.parse(text) as HttpResult["json"];
          } catch {
            json = null;
          }
          resolve({ status: res.statusCode ?? 0, json });
        });
      },
    );
    req.on("error", reject);
    if (opts.body !== undefined) req.write(opts.body);
    req.end();
  });
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "avc-avcd-"));
  deps = {
    storeDir: join(root, "store"),
    zfs: new FakeZfs(join(root, "zfs")),
    parent: PARENT,
    wsMountRoot: join(root, "ws-mounts"),
  };
  logs = [];
  server = createAvcdServer({ deps, token: TOKEN, logger: (line) => logs.push(line) });
  socket = join(root, "avcd.sock");
  await server.listen(socket);
});

afterEach(async () => {
  await server.close();
  rmSync(root, { recursive: true, force: true });
});

describe("avcd server (T2.3)", () => {
  it("requires the bearer token, serves /health, 404s unknown routes, logs one line per request", async () => {
    const noAuth = await httpRequest(socket, { path: "/health" });
    expect(noAuth.status).toBe(401);
    expect(noAuth.json?.error?.code).toBe("unauthorized");

    const wrong = await httpRequest(socket, { path: "/health", token: "nope" });
    expect(wrong.status).toBe(401);

    const health = await httpRequest(socket, { path: "/health", token: TOKEN });
    expect(health.status).toBe(200);
    expect(health.json).toMatchObject({ ok: true, parent: PARENT });

    const unknown = await httpRequest(socket, { path: "/nope", token: TOKEN });
    expect(unknown.status).toBe(404);
    expect(unknown.json?.error?.code).toBe("not_found");

    const wrongMethod = await httpRequest(socket, {
      method: "POST",
      path: "/health",
      token: TOKEN,
      body: "{}",
    });
    expect(wrongMethod.status).toBe(404);

    expect(logs).toEqual([
      "GET /health 401",
      "GET /health 401",
      "GET /health 200",
      "GET /nope 404",
      "POST /health 404",
    ]);
  });

  it("rejects bodies over 1 MB with 400", async () => {
    const big = await httpRequest(socket, {
      method: "POST",
      path: "/anything",
      token: TOKEN,
      body: "x".repeat(1_000_001),
    });
    expect(big.status).toBe(400);
    expect(big.json?.error?.code).toBe("usage");
  });

  it("chmods the socket 0660 and enforces a single instance via the lock file", async () => {
    expect(statSync(socket).mode & 0o777).toBe(0o660);
    expect(readFileSync(`${socket}.lock`, "utf8").trim()).toBe(String(process.pid));

    const second = createAvcdServer({ deps, token: TOKEN, logger: () => {} });
    await expect(second.listen(socket)).rejects.toThrow(/already running/);
    await second.close();

    await server.close();
    expect(existsSync(socket)).toBe(false);
    expect(existsSync(`${socket}.lock`)).toBe(false);
  });

  it("takes over a stale socket and lock from a dead process", async () => {
    await server.close();
    writeFileSync(socket, "stale socket file");
    writeFileSync(`${socket}.lock`, "999999999\n");

    const restarted = createAvcdServer({ deps, token: TOKEN, logger: () => {} });
    await restarted.listen(socket);
    const health = await httpRequest(socket, { path: "/health", token: TOKEN });
    expect(health.status).toBe(200);
    await restarted.close();
  });

  it("rejects every request when no token is configured", async () => {
    const noToken = createAvcdServer({ deps, token: null, logger: () => {} });
    const otherSocket = join(root, "other.sock");
    await noToken.listen(otherSocket);
    const res = await httpRequest(otherSocket, { path: "/health", token: "anything" });
    expect(res.status).toBe(401);
    await noToken.close();
  });
});
