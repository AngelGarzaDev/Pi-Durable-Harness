import { createServer, type Server } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { avcdRequest } from "../src/core/avcdClient.js";
import { AvcError } from "../src/core/errors.js";

describe("avcdRequest", () => {
  let dir: string;
  let socketPath: string;
  let server: Server;
  let connections = 0;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "avc-client-test-"));
    socketPath = join(dir, "avcd.sock");
    connections = 0;
    server = createServer((req, res) => {
      if (req.url === "/missing") {
        res.writeHead(404, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            error: { code: "workspace_not_found", message: "no such workspace" },
          }),
        );
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
    });
    server.on("connection", () => {
      connections += 1;
    });
    await new Promise<void>((resolve) => {
      server.listen(socketPath, () => resolve());
    });
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
    rmSync(dir, { recursive: true, force: true });
  });

  it("uses a fresh connection per request (no pooled keep-alive socket)", async () => {
    const first = await avcdRequest({ socketPath, token: "t", path: "/health" });
    expect(first.ok).toBe(true);
    const second = await avcdRequest({ socketPath, token: "t", path: "/health" });
    expect(second.ok).toBe(true);
    // Regression: with the default pooled agent this is 1, and reusing
    // that pooled socket after a long event-loop block (spawnSync test
    // run) fails with EPIPE because the server already closed it.
    expect(connections).toBe(2);
  });

  it("remaps server errors to AvcError exit codes", async () => {
    let caught: unknown = null;
    try {
      await avcdRequest({ socketPath, token: "t", path: "/missing" });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(AvcError);
    const err = caught as AvcError;
    expect(err.code).toBe("workspace_not_found");
    expect(err.exitCode).toBe(2);
  });
});
