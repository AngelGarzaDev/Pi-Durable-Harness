/**
 * T1.9 unit tests: fake Pi extension API + fake avc executable.
 *
 * The fake API captures the handlers the extension registers; the fake
 * execFile records every avc invocation so the test can assert the exact
 * argv (paths, --session/--entry/--tool/--call) without a real Pi or avc.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  registerAvcExtension,
  recordPathsFor,
  type AvcExecFile,
} from "../extension/pi/index.js";

type Handler = (event: never, ctx: never) => unknown;

interface FakePi {
  handlers: Map<string, Handler[]>;
  api: Parameters<typeof registerAvcExtension>[0];
}

function makeFakePi(): FakePi {
  const handlers = new Map<string, Handler[]>();
  const api = {
    on(event: string, handler: Handler) {
      const list = handlers.get(event) ?? [];
      list.push(handler);
      handlers.set(event, list);
    },
  };
  return { handlers, api: api as unknown as FakePi["api"] };
}

async function fire(pi: FakePi, event: string, payload: unknown, ctx: unknown): Promise<void> {
  for (const handler of pi.handlers.get(event) ?? []) {
    await handler(payload as never, ctx as never);
  }
}

interface ExecCall {
  bin: string;
  args: string[];
  cwd: string;
  timeout: number;
}

function makeExec(impl?: (call: ExecCall, index: number) => Promise<void>) {
  const calls: ExecCall[] = [];
  let active = 0;
  let maxActive = 0;
  const execFileImpl: AvcExecFile = async (bin, args, opts) => {
    const call: ExecCall = { bin, args: [...args], cwd: opts.cwd, timeout: opts.timeout };
    calls.push(call);
    active += 1;
    maxActive = Math.max(maxActive, active);
    try {
      if (impl) await impl(call, calls.length - 1);
    } finally {
      active -= 1;
    }
    return { stdout: "", stderr: "" };
  };
  return { calls, execFileImpl, maxActive: () => maxActive };
}

function makeCtx(overrides: {
  cwd?: string;
  sessionId?: string | null;
  leafId?: string | null;
  entries?: unknown[];
} = {}) {
  return {
    cwd: overrides.cwd ?? "/ws",
    sessionManager: {
      getSessionId: () => overrides.sessionId ?? "sess-1",
      getLeafId: () => overrides.leafId ?? "leaf-1",
      getCwd: () => overrides.cwd ?? "/ws",
      getEntries: () =>
        overrides.entries ?? [
          {
            id: "entry-user-0",
            type: "message",
            message: { role: "user", content: "hi" },
          },
          {
            id: "entry-assistant-1",
            type: "message",
            message: {
              role: "assistant",
              content: [
                { type: "text", text: "working" },
                { type: "toolCall", id: "call-1", name: "write" },
                { type: "toolCall", id: "call-2", name: "bash" },
              ],
            },
          },
        ],
    },
  };
}

describe("avc Pi extension (T1.9)", () => {
  let dir: string;
  let logFile: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "avc-ext-"));
    logFile = join(dir, "avc-extension.log");
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  function setup(execImpl?: (call: ExecCall, index: number) => Promise<void>) {
    const pi = makeFakePi();
    const fake = makeExec(execImpl);
    registerAvcExtension(pi.api, {
      env: { AVC_WORKSPACE: "/ws", AVC_BIN: "/fake/avc" },
      execFileImpl: fake.execFileImpl,
      logFile,
      binExists: () => true,
    });
    return { pi, fake };
  }

  it("records a write with its workspace-relative path and session/entry/call ids", async () => {
    const { pi, fake } = setup();
    const ctx = makeCtx();
    await fire(pi, "tool_execution_start", { toolCallId: "call-1", toolName: "write", args: { path: "notes.txt", content: "hello" } }, ctx);
    await fire(pi, "tool_execution_end", { toolCallId: "call-1", toolName: "write", result: {}, isError: false }, ctx);

    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0]?.bin).toBe("/fake/avc");
    expect(fake.calls[0]?.cwd).toBe("/ws");
    expect(fake.calls[0]?.timeout).toBe(30_000);
    expect(fake.calls[0]?.args).toEqual([
      "record",
      "notes.txt",
      "--session", "sess-1",
      "--entry", "entry-assistant-1",
      "--tool", "write",
      "--call", "call-1",
    ]);
  });

  it("records an edit in a subdirectory, resolving absolute paths against the workspace", async () => {
    const { pi, fake } = setup();
    const ctx = makeCtx();
    await fire(pi, "tool_execution_start", { toolCallId: "call-9", toolName: "edit", args: { path: "/ws/sub/a.md" } }, ctx);
    await fire(pi, "tool_execution_end", { toolCallId: "call-9", toolName: "edit", result: {}, isError: false }, ctx);

    expect(fake.calls[0]?.args.slice(0, 2)).toEqual(["record", "sub/a.md"]);
    // No assistant entry carries call-9, so the leaf id is the fallback entry.
    expect(fake.calls[0]?.args).toContain("--entry");
    expect(fake.calls[0]?.args[fake.calls[0]!.args.indexOf("--entry") + 1]).toBe("leaf-1");
  });

  it("records other tools (bash) with no paths so the whole tree is checked", async () => {
    const { pi, fake } = setup();
    const ctx = makeCtx();
    await fire(pi, "tool_execution_start", { toolCallId: "call-2", toolName: "bash", args: { command: "printf x > second.txt" } }, ctx);
    await fire(pi, "tool_execution_end", { toolCallId: "call-2", toolName: "bash", result: {}, isError: false }, ctx);

    expect(fake.calls[0]?.args).toEqual([
      "record",
      "--session", "sess-1",
      "--entry", "entry-assistant-1",
      "--tool", "bash",
      "--call", "call-2",
    ]);
  });

  it("snapshots at turn end with the turn's message entry id", async () => {
    const { pi, fake } = setup();
    const ctx = makeCtx();
    await fire(pi, "turn_end", { type: "turn_end", turnIndex: 3, messageEntryId: "entry-assistant-7" }, ctx);

    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0]?.args).toEqual([
      "snapshot",
      "--session", "sess-1",
      "--entry", "entry-assistant-7",
    ]);
  });

  it("falls back to a pathless record for write/edit paths outside the workspace", async () => {
    const { pi, fake } = setup();
    const ctx = makeCtx();
    await fire(pi, "tool_execution_start", { toolCallId: "call-3", toolName: "write", args: { path: "../evil.txt" } }, ctx);
    await fire(pi, "tool_execution_end", { toolCallId: "call-3", toolName: "write", result: {}, isError: false }, ctx);

    expect(fake.calls[0]?.args[0]).toBe("record");
    expect(fake.calls[0]?.args[1]).toBe("--session");
  });

  it("runs avc calls one at a time, in order, through the queue", async () => {
    const { pi, fake } = setup(async (_call, index) => {
      if (index === 0) await new Promise((r) => setTimeout(r, 25));
    });
    const ctx = makeCtx();
    await fire(pi, "tool_execution_start", { toolCallId: "call-1", toolName: "write", args: { path: "a.txt" } }, ctx);
    await fire(pi, "tool_execution_start", { toolCallId: "call-2", toolName: "bash", args: { command: "true" } }, ctx);

    const first = fire(pi, "tool_execution_end", { toolCallId: "call-1", toolName: "write", result: {}, isError: false }, ctx);
    const second = fire(pi, "tool_execution_end", { toolCallId: "call-2", toolName: "bash", result: {}, isError: false }, ctx);
    await Promise.all([first, second]);

    expect(fake.maxActive()).toBe(1);
    expect(fake.calls.map((c) => c.args[c.args.indexOf("--call") + 1])).toEqual(["call-1", "call-2"]);
  });

  it("logs exec failures and keeps processing later events", async () => {
    const { pi, fake } = setup(async (_call, index) => {
      if (index === 0) throw new Error("avc exploded");
    });
    const ctx = makeCtx();
    await fire(pi, "tool_execution_start", { toolCallId: "call-1", toolName: "write", args: { path: "a.txt" } }, ctx);
    await fire(pi, "tool_execution_end", { toolCallId: "call-1", toolName: "write", result: {}, isError: false }, ctx);
    await fire(pi, "tool_execution_start", { toolCallId: "call-2", toolName: "bash", args: { command: "true" } }, ctx);
    await fire(pi, "tool_execution_end", { toolCallId: "call-2", toolName: "bash", result: {}, isError: false }, ctx);

    expect(fake.calls).toHaveLength(2);
    expect(readFileSync(logFile, "utf8")).toContain("avc exploded");
  });

  it("does nothing but one startup warning when AVC_WORKSPACE is unset", async () => {
    const pi = makeFakePi();
    const fake = makeExec();
    registerAvcExtension(pi.api, {
      env: {},
      execFileImpl: fake.execFileImpl,
      logFile,
      binExists: () => true,
    });

    expect(pi.handlers.size).toBe(0);
    const log = readFileSync(logFile, "utf8");
    expect(log.match(/AVC_WORKSPACE is not set/g)).toHaveLength(1);
    expect(fake.calls).toHaveLength(0);
  });

  it("does nothing but one startup warning when the avc binary is missing", () => {
    const pi = makeFakePi();
    registerAvcExtension(pi.api, {
      env: { AVC_WORKSPACE: "/ws", AVC_BIN: "avc" },
      execFileImpl: makeExec().execFileImpl,
      logFile,
      binExists: () => false,
    });

    expect(pi.handlers.size).toBe(0);
    const log = readFileSync(logFile, "utf8");
    expect(log.match(/avc binary not found/g)).toHaveLength(1);
  });

  it("recordPathsFor accepts only workspaces-relative write/edit paths", () => {
    expect(recordPathsFor("write", { path: "a/b.txt" }, "/ws", "/ws")).toEqual(["a/b.txt"]);
    expect(recordPathsFor("edit", { path: "/ws/a.txt" }, "/elsewhere", "/ws")).toEqual(["a.txt"]);
    expect(recordPathsFor("read", { path: "a.txt" }, "/ws", "/ws")).toEqual([]);
    expect(recordPathsFor("write", { path: "/etc/passwd" }, "/ws", "/ws")).toEqual([]);
    expect(recordPathsFor("write", {}, "/ws", "/ws")).toEqual([]);
    expect(recordPathsFor("write", null, "/ws", "/ws")).toEqual([]);
  });
});
