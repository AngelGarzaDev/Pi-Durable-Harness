import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, beforeEach, afterEach } from "node:test";
import {
  deriveAvcWorkspaceName,
  handleAvcEnsure,
  handleAvcRecord,
  handleAvcSnapshot,
  toWorkspaceRelative,
  type AvcDeps,
  type AvcExec,
} from "../runner/avc.ts";

interface ExecCall {
  bin: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
}

let root: string;
let wsDir: string;
let storeDir: string;
let calls: ExecCall[];
let execResult: { stdout: string; stderr: string; exitCode: number };

const exec: AvcExec = async (bin, args, opts) => {
  calls.push({ bin, args, cwd: opts.cwd, env: opts.env });
  return execResult;
};

function deps(extra: Partial<AvcDeps> = {}): AvcDeps {
  return {
    root,
    virtualRoot: "/workspace",
    storeDir,
    bin: "avc",
    exec,
    ...extra,
  };
}

// /workspace/team maps to root/team.
function seedWorkspace(): void {
  wsDir = join(root, "team");
  mkdirSync(join(wsDir, ".avc"), { recursive: true });
  writeFileSync(join(wsDir, ".avc", "workspace"), "team\n");
  writeFileSync(join(wsDir, "notes.md"), "hello\n");
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "avc-runner-"));
  storeDir = join(root, "store");
  mkdirSync(storeDir, { recursive: true });
  calls = [];
  execResult = { stdout: "recorded\n", stderr: "", exitCode: 0 };
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("toWorkspaceRelative", () => {
  it("passes relative paths through and strips the virtual root", () => {
    assert.equal(toWorkspaceRelative("notes/todo.md", "/workspace"), "notes/todo.md");
    assert.equal(toWorkspaceRelative("./notes/todo.md", "/workspace"), "notes/todo.md");
    assert.equal(toWorkspaceRelative("/workspace/notes/todo.md", "/workspace"), "notes/todo.md");
  });

  it("returns undefined for absent paths", () => {
    assert.equal(toWorkspaceRelative(undefined, "/workspace"), undefined);
    assert.equal(toWorkspaceRelative(null, "/workspace"), undefined);
    assert.equal(toWorkspaceRelative("", "/workspace"), undefined);
  });

  it("returns null for paths outside or escaping the workspace", () => {
    assert.equal(toWorkspaceRelative("/etc/passwd", "/workspace"), null);
    assert.equal(toWorkspaceRelative("../secret", "/workspace"), null);
    assert.equal(toWorkspaceRelative("a/../../secret", "/workspace"), null);
    assert.equal(toWorkspaceRelative("/workspace/../secret", "/workspace"), null);
    assert.equal(toWorkspaceRelative(42, "/workspace"), null);
  });
});

describe("handleAvcRecord", () => {
  it("execs avc record with ids in the workspace dir", async () => {
    seedWorkspace();
    const r = await handleAvcRecord(
      {
        conversationId: "conv-1",
        workspace: "/workspace/team",
        entryId: "entry-asst",
        toolCallId: "call_write_1",
        toolName: "write",
        path: "/workspace/team/notes/todo.md",
      },
      deps(),
    );
    assert.equal(r.status, 200);
    assert.equal((r.body as { ok: boolean }).ok, true);
    assert.equal(calls.length, 1);
    assert.equal(calls[0]?.bin, "avc");
    assert.deepEqual(calls[0]?.args, [
      "record",
      "notes/todo.md",
      "--session", "conv-1",
      "--entry", "entry-asst",
      "--tool", "write",
      "--call", "call_write_1",
    ]);
    assert.equal(calls[0]?.cwd, wsDir);
    assert.equal(calls[0]?.env.AVC_STORE, storeDir);
    assert.equal(calls[0]?.env.AVC_WORKSPACE, wsDir);
    assert.equal(calls[0]?.env.AVC_ACTOR, "chat-conv-1");
  });

  it("records bash tools pathless (whole-tree scan)", async () => {
    seedWorkspace();
    const r = await handleAvcRecord(
      {
        conversationId: "conv-1",
        workspace: "/workspace/team",
        entryId: "entry-asst",
        toolCallId: "call_bash_1",
        toolName: "bash",
      },
      deps(),
    );
    assert.equal(r.status, 200);
    assert.deepEqual(calls[0]?.args, [
      "record",
      "--session", "conv-1",
      "--entry", "entry-asst",
      "--tool", "bash",
      "--call", "call_bash_1",
    ]);
  });

  it("refuses with 501 when AVC_STORE is unset", async () => {
    seedWorkspace();
    const r = await handleAvcRecord(
      {
        conversationId: "conv-1",
        workspace: "/workspace/team",
        entryId: "e",
        toolCallId: "x",
        toolName: "bash",
      },
      deps({ storeDir: undefined, env: {} }),
    );
    assert.equal(r.status, 501);
    assert.equal(calls.length, 0);
  });

  it("refuses with 404 when the dir has no .avc/workspace marker", async () => {
    mkdirSync(join(root, "plain"), { recursive: true });
    const r = await handleAvcRecord(
      {
        conversationId: "conv-1",
        workspace: "/workspace/plain",
        entryId: "e",
        toolCallId: "x",
        toolName: "bash",
      },
      deps(),
    );
    assert.equal(r.status, 404);
    assert.equal(calls.length, 0);
  });

  it("refuses a workspace outside the root", async () => {
    const r = await handleAvcRecord(
      {
        conversationId: "conv-1",
        workspace: "/etc",
        entryId: "e",
        toolCallId: "x",
        toolName: "bash",
      },
      deps({ isInsideVirtual: (p) => p.startsWith("/workspace") }),
    );
    assert.equal(r.status, 400);
    assert.equal(calls.length, 0);
  });

  it("refuses a file path escaping the workspace", async () => {
    seedWorkspace();
    const r = await handleAvcRecord(
      {
        conversationId: "conv-1",
        workspace: "/workspace/team",
        entryId: "e",
        toolCallId: "x",
        toolName: "write",
        path: "../outside.md",
      },
      deps(),
    );
    assert.equal(r.status, 400);
    assert.equal(calls.length, 0);
  });

  it("requires conversationId, entryId, toolCallId and toolName", async () => {
    seedWorkspace();
    for (const body of [
      { entryId: "e", toolCallId: "x", toolName: "bash" },
      { conversationId: "c", toolCallId: "x", toolName: "bash" },
      { conversationId: "c", entryId: "e", toolName: "bash" },
      { conversationId: "c", entryId: "e", toolCallId: "x" },
    ]) {
      const r = await handleAvcRecord(body, deps());
      assert.equal(r.status, 400);
    }
    assert.equal(calls.length, 0);
  });

  it("passes an avc failure through as ok:false with its exit code", async () => {
    seedWorkspace();
    execResult = { stdout: "", stderr: "avc: usage: bad\n", exitCode: 1 };
    const r = await handleAvcRecord(
      {
        conversationId: "conv-1",
        workspace: "/workspace/team",
        entryId: "e",
        toolCallId: "x",
        toolName: "bash",
      },
      deps(),
    );
    assert.equal(r.status, 200);
    const body = r.body as { ok: boolean; exitCode: number; stderr: string };
    assert.equal(body.ok, false);
    assert.equal(body.exitCode, 1);
    assert.match(body.stderr, /bad/);
  });

  it("honors an explicit actor from the payload", async () => {
    seedWorkspace();
    await handleAvcRecord(
      {
        conversationId: "conv-1",
        workspace: "/workspace/team",
        entryId: "e",
        toolCallId: "x",
        toolName: "bash",
        actor: "agent_d",
      },
      deps(),
    );
    assert.equal(calls[0]?.env.AVC_ACTOR, "agent_d");
  });

  it("falls back to the scope base when no workspace path is given", async () => {
    seedWorkspace();
    const r = await handleAvcRecord(
      { conversationId: "conv-1", entryId: "e", toolCallId: "x", toolName: "bash" },
      deps({ scopeBase: wsDir }),
    );
    assert.equal(r.status, 200);
    assert.equal(calls[0]?.cwd, wsDir);
    assert.ok(existsSync(join(wsDir, ".avc", "workspace")));
  });
});

describe("handleAvcSnapshot", () => {
  it("execs avc snapshot --session/--entry", async () => {
    seedWorkspace();
    const r = await handleAvcSnapshot(
      { conversationId: "conv-1", workspace: "/workspace/team", entryId: "entry-last" },
      deps(),
    );
    assert.equal(r.status, 200);
    assert.deepEqual(calls[0]?.args, [
      "snapshot",
      "--session", "conv-1",
      "--entry", "entry-last",
    ]);
  });

  it("requires conversationId and entryId", async () => {
    seedWorkspace();
    assert.equal((await handleAvcSnapshot({ entryId: "e" }, deps())).status, 400);
    assert.equal((await handleAvcSnapshot({ conversationId: "c" }, deps())).status, 400);
    assert.equal(calls.length, 0);
  });
});

describe("deriveAvcWorkspaceName", () => {
  it("sanitizes the folder basename to the avc name rules", () => {
    assert.equal(deriveAvcWorkspaceName("/workspace/pdw-chat-1"), "pdw-chat-1");
    assert.equal(deriveAvcWorkspaceName("/workspace"), "workspace");
    assert.equal(deriveAvcWorkspaceName("/workspace/My Folder!"), "my-folder");
    assert.equal(deriveAvcWorkspaceName("/workspace/---"), undefined);
    assert.equal(deriveAvcWorkspaceName(`/workspace/${"a".repeat(50)}`)?.length, 41);
  });
});

describe("handleAvcEnsure", () => {
  it("creates a workspace cloned from main in an empty folder", async () => {
    const dir = join(root, "pdw-chat-9");
    mkdirSync(dir, { recursive: true });
    const r = await handleAvcEnsure({ conversationId: "conv-9", workspace: "/workspace/pdw-chat-9" }, deps());
    assert.equal(r.status, 200);
    const body = r.body as { ok: boolean; created: boolean; workspace: string };
    assert.equal(body.ok, true);
    assert.equal(body.created, true);
    assert.equal(body.workspace, "pdw-chat-9");
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0]?.args, ["ws", "create", "pdw-chat-9", "--path", dir, "--actor", "chat-conv-9"]);
    assert.equal(calls[0]?.cwd, dir);
    assert.equal(calls[0]?.env.AVC_STORE, storeDir);
    assert.equal(calls[0]?.env.AVC_WORKSPACE, dir);
  });

  it("leaves an existing workspace alone", async () => {
    seedWorkspace();
    const r = await handleAvcEnsure({ conversationId: "conv-1", workspace: "/workspace/team" }, deps());
    assert.equal(r.status, 200);
    const body = r.body as { ok: boolean; created: boolean; workspace: string };
    assert.equal(body.created, false);
    assert.equal(body.workspace, "team");
    assert.equal(calls.length, 0);
  });

  it("refuses a non-empty folder without a marker (409, nothing execs)", async () => {
    const dir = join(root, "plain");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "existing.txt"), "keep me\n");
    const r = await handleAvcEnsure({ conversationId: "conv-1", workspace: "/workspace/plain" }, deps());
    assert.equal(r.status, 409);
    assert.match(String((r.body as { error?: unknown }).error), /not empty/);
    assert.equal(calls.length, 0);
  });

  it("refuses with 501 when AVC_STORE is unset", async () => {
    mkdirSync(join(root, "pdw-chat-9"), { recursive: true });
    const r = await handleAvcEnsure(
      { conversationId: "conv-9", workspace: "/workspace/pdw-chat-9" },
      deps({ storeDir: undefined, env: {} }),
    );
    assert.equal(r.status, 501);
    assert.equal(calls.length, 0);
  });

  it("requires conversationId", async () => {
    const r = await handleAvcEnsure({ workspace: "/workspace/pdw-chat-9" }, deps());
    assert.equal(r.status, 400);
    assert.equal(calls.length, 0);
  });

  it("provisions a folder holding only the app-written AGENTS.md and records it", async () => {
    const dir = join(root, "folderchat");
    mkdirSync(dir, { recursive: true });
    const agents = "# folderchat\n\nYour workspace for this chat is /workspace/folderchat.\n";
    writeFileSync(join(dir, "AGENTS.md"), agents);
    const r = await handleAvcEnsure({ conversationId: "conv-7", workspace: "/workspace/folderchat" }, deps());
    assert.equal(r.status, 200);
    const body = r.body as { ok: boolean; created: boolean; workspace: string; agentsMd: boolean; agentsMdRecorded: boolean };
    assert.equal(body.ok, true);
    assert.equal(body.created, true);
    assert.equal(body.workspace, "folderchat");
    assert.equal(body.agentsMd, true);
    assert.equal(body.agentsMdRecorded, true);
    assert.equal(readFileSync(join(dir, "AGENTS.md"), "utf8"), agents);
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[0]?.args, ["ws", "create", "folderchat", "--path", dir, "--actor", "chat-conv-7"]);
    assert.deepEqual(calls[1]?.args, ["record", "AGENTS.md", "--session", "conv-7", "--tool", "avc-ensure"]);
    assert.equal(calls[1]?.cwd, dir);
  });

  it("refuses AGENTS.md plus any other file (409, AGENTS.md untouched)", async () => {
    const dir = join(root, "mixed");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "AGENTS.md"), "# mixed\n");
    writeFileSync(join(dir, "poem.txt"), "draft\n");
    const r = await handleAvcEnsure({ conversationId: "conv-1", workspace: "/workspace/mixed" }, deps());
    assert.equal(r.status, 409);
    assert.equal(calls.length, 0);
    assert.equal(readFileSync(join(dir, "AGENTS.md"), "utf8"), "# mixed\n");
  });

  it("restores AGENTS.md when ws create fails", async () => {
    const dir = join(root, "folderchat2");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "AGENTS.md"), "# folderchat2\n");
    execResult = { stdout: "", stderr: "avc: usage: boom\n", exitCode: 1 };
    const r = await handleAvcEnsure({ conversationId: "conv-9", workspace: "/workspace/folderchat2" }, deps());
    assert.equal(r.status, 409);
    assert.equal(calls.length, 1);
    assert.equal(readFileSync(join(dir, "AGENTS.md"), "utf8"), "# folderchat2\n");
  });

  it("surfaces an avc ws create failure as 409 with its stderr", async () => {
    mkdirSync(join(root, "pdw-chat-9"), { recursive: true });
    execResult = { stdout: "", stderr: "avc: usage: workspace already exists: pdw-chat-9\n", exitCode: 1 };
    const r = await handleAvcEnsure({ conversationId: "conv-9", workspace: "/workspace/pdw-chat-9" }, deps());
    assert.equal(r.status, 409);
    assert.match(String((r.body as { error?: unknown }).error), /already exists/);
    assert.equal(calls.length, 1);
  });
});
