/**
 * Client for the avcd HTTP-over-unix-socket API (docs/AGENT-VCS.md T2.3/T2.4).
 *
 * Server errors (`{error:{code,message}}`) are remapped back to
 * AvcError with the matching process exit code (400→1, 404→2, 409→3,
 * anything else→5), so CLI output looks the same whether a command
 * ran locally or through the daemon.
 */
import { request } from "node:http";
import { AvcError, internalError, type AvcExitCode } from "./errors.js";
import type { ManifestEntry } from "./manifest.js";

export interface AvcdRequestOpts {
  socketPath: string;
  token: string | null;
  method?: string;
  path: string;
  body?: unknown;
  timeoutMs?: number;
}

export function avcdRequest(opts: AvcdRequestOpts): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const method = opts.method ?? "GET";
    const headers: Record<string, string> = {};
    if (opts.token !== null && opts.token !== "") {
      headers.authorization = `Bearer ${opts.token}`;
    }
    let payload: string | undefined;
    if (opts.body !== undefined) {
      payload = JSON.stringify(opts.body);
      headers["content-type"] = "application/json";
      headers["content-length"] = String(Buffer.byteLength(payload));
    }
    const req = request(
      // agent:false: fresh connection per request. The default global
      // agent pools keep-alive sockets; after a caller blocks the event
      // loop for a long stretch (the worker runs the test command via
      // spawnSync), the pooled socket has been closed by the server
      // (idle timeout) and the next write fails with EPIPE.
      { socketPath: opts.socketPath, method, path: opts.path, headers, agent: false },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          let parsed: unknown = null;
          if (text !== "") {
            try {
              parsed = JSON.parse(text) as unknown;
            } catch {
              parsed = null;
            }
          }
          const status = res.statusCode ?? 0;
          if (status >= 400) {
            let code = "avcd_error";
            let message = text !== "" ? text : `avcd request failed (${status})`;
            if (parsed !== null && typeof parsed === "object" && "error" in parsed) {
              const errObj = (parsed as { error?: { code?: unknown; message?: unknown } }).error;
              if (errObj !== undefined && typeof errObj.code === "string") code = errObj.code;
              if (errObj !== undefined && typeof errObj.message === "string") {
                message = errObj.message;
              }
            }
            const exitCode: AvcExitCode =
              status === 404 ? 2 : status === 409 ? 3 : status === 400 ? 1 : 5;
            reject(new AvcError(code, exitCode, message));
            return;
          }
          resolve(
            parsed !== null && typeof parsed === "object"
              ? (parsed as Record<string, unknown>)
              : {},
          );
        });
      },
    );
    const timeoutMs = opts.timeoutMs ?? 30_000;
    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error(`avcd request timed out after ${timeoutMs}ms`));
    });
    req.on("error", (err) => {
      reject(internalError(`cannot reach avcd at ${opts.socketPath}: ${err.message}`));
    });
    if (payload !== undefined) req.write(payload);
    req.end();
  });
}

export interface RemoteWorkspace {
  name: string;
  path: string;
  baseSnapshotId: number;
  snapshotId: number;
  fileCount: number;
}

export async function createWorkspaceRemote(
  socketPath: string,
  token: string | null,
  input: { name: string; actor: string },
): Promise<RemoteWorkspace> {
  const res = await avcdRequest({
    socketPath,
    token,
    method: "POST",
    path: "/workspaces",
    body: input,
  });
  return res as unknown as RemoteWorkspace;
}

export async function syncMainRemote(
  socketPath: string,
  token: string | null,
): Promise<{ snapshotId: number; manifestHash: string }> {
  const res = await avcdRequest({ socketPath, token, method: "POST", path: "/main/sync", body: {} });
  return res as unknown as { snapshotId: number; manifestHash: string };
}

export async function createTestTreeRemote(
  socketPath: string,
  token: string | null,
  manifestHash: string,
): Promise<{ id: string; name: string; path: string; dataset: string }> {
  const res = await avcdRequest({
    socketPath,
    token,
    method: "POST",
    path: "/test-trees",
    body: { manifestHash },
  });
  return res as unknown as { id: string; name: string; path: string; dataset: string };
}

export async function deleteTestTreeRemote(
  socketPath: string,
  token: string | null,
  id: string,
): Promise<{ id: string; deleted: boolean }> {
  const res = await avcdRequest({
    socketPath,
    token,
    method: "DELETE",
    path: `/test-trees/${encodeURIComponent(id)}`,
  });
  return res as unknown as { id: string; deleted: boolean };
}

export async function checkpointWorkspaceRemote(
  socketPath: string,
  token: string | null,
  name: string,
  timeoutMs = 120_000,
): Promise<{ name: string; snapshot: string; changedPaths: string[] }> {
  const res = await avcdRequest({
    socketPath,
    token,
    method: "POST",
    path: `/workspaces/${encodeURIComponent(name)}/checkpoint`,
    body: {},
    timeoutMs,
  });
  return res as unknown as { name: string; snapshot: string; changedPaths: string[] };
}
