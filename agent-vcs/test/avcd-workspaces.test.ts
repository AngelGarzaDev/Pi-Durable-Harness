import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { request, type IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { putBlob } from "../src/core/blobs.js";
import { initStore } from "../src/core/db.js";
import { scanTree, type ScannedEntry } from "../src/core/scan.js";
import { readState } from "../src/core/state.js";
import { abandonWorkspace, importTree } from "../src/core/workspaces.js";
import { createAvcdServer, type AvcdServerHandle } from "../src/daemon/main.js";
import { setupDatasets, type AvcdDeps } from "../src/daemon/ops.js";
import { FakeZfs } from "./fakes.js";

const PARENT = "faststore/avc";
const TOKEN = "test-token";

let root: string;
let storeDir: string;
let wsMountRoot: string;
let fake: FakeZfs;
let deps: AvcdDeps;
let server: AvcdServerHandle;
let socket: string;
let srcDir: string;
let imported: { snapshotId: number; manifestHash: string };

interface HttpResult {
  status: number;
  json: Record<string, unknown> | null;
}

function httpRequest(
  socketPath: string,
  opts: { method?: string; path: string; body?: unknown },
): Promise<HttpResult> {
  return new Promise((resolve, reject) => {
    const payload = opts.body !== undefined ? JSON.stringify(opts.body) : undefined;
    const headers: Record<string, string> = { authorization: `Bearer ${TOKEN}` };
    if (payload !== undefined) {
      headers["content-type"] = "application/json";
      headers["content-length"] = String(Buffer.byteLength(payload));
    }
    const req = request(
      { socketPath, method: opts.method ?? "GET", path: opts.path, headers },
      (res: IncomingMessage) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          let json: Record<string, unknown> | null = null;
          try {
            json = JSON.parse(text) as Record<string, unknown>;
          } catch {
            json = null;
          }
          resolve({ status: res.statusCode ?? 0, json });
        });
      },
    );
    req.on("error", reject);
    if (payload !== undefined) req.write(payload);
    req.end();
  });
}

function rawRequest(socketPath: string, body: string): Promise<HttpResult> {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        socketPath,
        method: "POST",
        path: "/workspaces",
        headers: {
          authorization: `Bearer ${TOKEN}`,
          "content-type": "application/json",
          "content-length": String(Buffer.byteLength(body)),
        },
      },
      (res: IncomingMessage) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => {
          let json: Record<string, unknown> | null = null;
          try {
            json = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
          } catch {
            json = null;
          }
          resolve({ status: res.statusCode ?? 0, json });
        });
      },
    );
    req.on("error", reject);
    req.write(body);
    req.end();
  });
}

function write(rootDir: string, rel: string, content: string): void {
  const full = join(rootDir, rel);
  mkdirSync(join(full, ".."), { recursive: true });
  writeFileSync(full, content);
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "avc-avcd-ws-"));
  storeDir = join(root, "store");
  wsMountRoot = join(root, "ws-mounts");
  fake = new FakeZfs(join(root, "zfs"));
  deps = { storeDir, zfs: fake, parent: PARENT, wsMountRoot };

  await setupDatasets(deps);
  initStore(storeDir);

  srcDir = join(root, "src");
  write(srcDir, "hello.txt", "hello\n");
  write(srcDir, "sub/world.md", "world\n");
  write(srcDir, "run.sh", "echo hi\n");
  chmodSync(join(srcDir, "run.sh"), 0o755);
  symlinkSync("hello.txt", join(srcDir, "link"));
  imported = importTree(storeDir, srcDir, {});

  server = createAvcdServer({ deps, token: TOKEN, logger: () => {} });
  socket = join(root, "avcd.sock");
  await server.listen(socket);
});

afterEach(async () => {
  await server.close();
  rmSync(root, { recursive: true, force: true });
});

describe("avcd workspaces (T2.4)", () => {
  it("creates isolated workspace clones from main (syncing main first)", async () => {
    const one = await httpRequest(socket, {
      method: "POST",
      path: "/workspaces",
      body: { name: "one", actor: "agent_d" },
    });
    expect(one.status).toBe(200);
    expect(one.json).toMatchObject({
      name: "one",
      path: join(wsMountRoot, "one"),
      baseSnapshotId: imported.snapshotId,
      fileCount: 4,
    });
    // main@s<id> was synced as part of workspace creation.
    expect(await fake.exists(`${PARENT}/main@s${imported.snapshotId}`)).toBe(true);
    expect(await fake.exists(`${PARENT}/ws/one@r0`)).toBe(true);
    const onePath = join(wsMountRoot, "one");
    expect(readFileSync(join(onePath, "hello.txt"), "utf8")).toBe("hello\n");
    expect(readState(onePath)?.snapshotId).toBe(one.json?.snapshotId);

    const two = await httpRequest(socket, {
      method: "POST",
      path: "/workspaces",
      body: { name: "two", actor: "agent_d" },
    });
    expect(two.status).toBe(200);

    // Isolation: edits in one clone do not leak into the other.
    writeFileSync(join(onePath, "hello.txt"), "edited in one\n");
    expect(readFileSync(join(wsMountRoot, "two", "hello.txt"), "utf8")).toBe("hello\n");
    expect(readFileSync(join(onePath, "hello.txt"), "utf8")).toBe("edited in one\n");

    const got = await httpRequest(socket, { path: "/workspaces/one" });
    expect(got.status).toBe(200);
    expect(got.json).toMatchObject({ name: "one", status: "active", path: onePath });

    const listed = await httpRequest(socket, { path: "/workspaces" });
    expect(listed.status).toBe(200);
    expect((listed.json?.workspaces as Array<{ name: string }>).map((w) => w.name)).toEqual([
      "one",
      "two",
    ]);

    const missing = await httpRequest(socket, { path: "/workspaces/nope" });
    expect(missing.status).toBe(404);
  });

  it("refuses duplicate/bad names, DELETEs active workspaces with 409, succeeds after abandon", async () => {
    await httpRequest(socket, {
      method: "POST",
      path: "/workspaces",
      body: { name: "one", actor: "agent_d" },
    });

    const dup = await httpRequest(socket, {
      method: "POST",
      path: "/workspaces",
      body: { name: "one", actor: "agent_d" },
    });
    expect(dup.status).toBe(400);

    const bad = await httpRequest(socket, {
      method: "POST",
      path: "/workspaces",
      body: { name: "Bad_Name", actor: "agent_d" },
    });
    expect(bad.status).toBe(400);

    const delActive = await httpRequest(socket, { method: "DELETE", path: "/workspaces/one" });
    expect(delActive.status).toBe(409);

    abandonWorkspace(storeDir, "one");
    const del = await httpRequest(socket, { method: "DELETE", path: "/workspaces/one" });
    expect(del.status).toBe(200);
    expect(await fake.exists(`${PARENT}/ws/one`)).toBe(false);
  });

  it("POST /main/sync reports the current main snapshot", async () => {
    const res = await httpRequest(socket, { method: "POST", path: "/main/sync", body: {} });
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({
      ok: true,
      snapshotId: imported.snapshotId,
      manifestHash: imported.manifestHash,
    });
  });

  it("creates test trees matching a candidate manifest and deletes them", async () => {
    const scanned: ScannedEntry[] = scanTree(srcDir, {}).entries;
    const candidate = scanned
      .map((e) => ({ path: e.path, mode: e.mode, hash: e.hash }))
      .filter((e) => e.path !== "sub/world.md")
      .map((e) =>
        e.path === "hello.txt"
          ? { ...e, hash: putBlob(storeDir, Buffer.from("candidate\n")) }
          : e,
      );
    candidate.push({
      path: "added.txt",
      mode: "644" as const,
      hash: putBlob(storeDir, Buffer.from("added\n")),
    });

    const created = await httpRequest(socket, {
      method: "POST",
      path: "/test-trees",
      body: { entries: candidate },
    });
    expect(created.status).toBe(200);
    const treePath = created.json?.path as string;
    const dataset = created.json?.dataset as string;
    expect(treePath).toBe(join(wsMountRoot, "_test", "1"));

    const scannedTree = scanTree(treePath, {}).entries.map((e) => ({
      path: e.path,
      mode: e.mode,
      hash: e.hash,
    }));
    const sortedCandidate = [...candidate].sort((a, b) => (a.path < b.path ? -1 : 1));
    expect(scannedTree).toEqual(sortedCandidate);
    expect(readFileSync(join(treePath, "hello.txt"), "utf8")).toBe("candidate\n");
    expect(existsSync(join(treePath, "sub/world.md"))).toBe(false);

    const del = await httpRequest(socket, {
      method: "DELETE",
      path: `/test-trees/${created.json?.id as string}`,
    });
    expect(del.status).toBe(200);
    expect(await fake.exists(dataset)).toBe(false);

    const delAgain = await httpRequest(socket, { method: "DELETE", path: "/test-trees/1" });
    expect(delAgain.status).toBe(404);

    const badId = await httpRequest(socket, { method: "DELETE", path: "/test-trees/abc" });
    expect(badId.status).toBe(400);
  });

  it("validates request bodies", async () => {
    const noName = await httpRequest(socket, {
      method: "POST",
      path: "/workspaces",
      body: { actor: "agent_d" },
    });
    expect(noName.status).toBe(400);

    const badJson = await rawRequest(socket, "{not json");
    expect(badJson.status).toBe(400);

    const badEntries = await httpRequest(socket, {
      method: "POST",
      path: "/test-trees",
      body: { entries: "nope" },
    });
    expect(badEntries.status).toBe(400);
  });
});
