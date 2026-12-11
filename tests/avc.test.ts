import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  AVC_EXTENSION,
  avcEnsureWorkspace,
  avcExtension,
  avcRecord,
  buildAvcRecords,
  toolCallPath,
} from "../src/avc.ts";
import { loadConfig } from "../src/config.ts";
import type { EntryRecord } from "@earendil-works/pi-durable";

// buildAvcRecords reads EntryRecord.model, so wrap bare messages the way pi-durable stores them.
const asEntry = (messages: unknown[]): EntryRecord => ({ model: messages } as unknown as EntryRecord);

// ---------------------------------------------------------------------------
// AVC recording flag: off by default, on only with AVC_RECORDING=1.
// ---------------------------------------------------------------------------

describe("AVC_RECORDING flag", () => {
  it("defaults off", () => {
    assert.equal(loadConfig({}).avcRecording, false);
    assert.equal(loadConfig({ AVC_RECORDING: "0" }).avcRecording, false);
  });

  it("is on with AVC_RECORDING=1", () => {
    assert.equal(loadConfig({ AVC_RECORDING: "1" }).avcRecording, true);
  });
});

// ---------------------------------------------------------------------------
// Payload building: pair assistant tool calls with their results.
// ---------------------------------------------------------------------------

const ASSISTANT = {
  role: "assistant" as const,
  content: [
    {
      type: "toolCall" as const,
      id: "call_write_1",
      name: "write",
      arguments: { path: "notes/todo.md", content: "hi" },
    },
    {
      type: "toolCall" as const,
      id: "call_bash_1",
      name: "bash",
      arguments: { command: "ls" },
    },
  ],
  api: "openai-completions",
  provider: "openai",
  model: "gpt-x",
  usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
  stopReason: "toolUse" as const,
  timestamp: 1,
};

const RESULTS = [
  {
    role: "toolResult" as const,
    toolCallId: "call_write_1",
    toolName: "write",
    content: [{ type: "text" as const, text: "ok" }],
    isError: false,
    timestamp: 2,
  },
  {
    role: "toolResult" as const,
    toolCallId: "call_bash_1",
    toolName: "bash",
    content: [{ type: "text" as const, text: "files" }],
    isError: false,
    timestamp: 3,
  },
];

describe("buildAvcRecords", () => {
  it("pairs write (with path) and bash (pathless) records", () => {
    const records = buildAvcRecords({
      conversationId: "conv-1",
      workspace: "/workspace/team",
      entryId: "entry-asst",
      assistant: asEntry([ASSISTANT]),
      results: RESULTS.map((m) => asEntry([m])),
    });
    assert.deepEqual(records, [
      {
        conversationId: "conv-1",
        workspace: "/workspace/team",
        entryId: "entry-asst",
        toolCallId: "call_write_1",
        toolName: "write",
        path: "notes/todo.md",
      },
      {
        conversationId: "conv-1",
        workspace: "/workspace/team",
        entryId: "entry-asst",
        toolCallId: "call_bash_1",
        toolName: "bash",
      },
    ]);
  });

  it("falls back to result-only records when the assistant entry is gone", () => {
    const records = buildAvcRecords({
      conversationId: "conv-1",
      workspace: "/workspace",
      entryId: "entry-asst",
      assistant: undefined,
      results: RESULTS.map((m) => asEntry([m])),
    });
    assert.equal(records.length, 2);
    assert.equal(records[0]?.toolName, "write");
    assert.equal(records[0]?.path, undefined);
  });

  it("skips results with no tool name", () => {
    const records = buildAvcRecords({
      conversationId: "c",
      workspace: "/workspace",
      entryId: "e",
      assistant: undefined,
      results: [asEntry([{ role: "toolResult", toolCallId: "x", toolName: "", content: [], isError: false, timestamp: 1 }])],
    });
    assert.deepEqual(records, []);
  });
});

describe("toolCallPath", () => {
  it("returns the path for write/edit only", () => {
    assert.equal(toolCallPath("write", { path: "a.md" }), "a.md");
    assert.equal(toolCallPath("edit", { path: "a.md" }), "a.md");
    assert.equal(toolCallPath("bash", { path: "a.md" }), undefined);
    assert.equal(toolCallPath("write", {}), undefined);
    assert.equal(toolCallPath("write", { path: 42 }), undefined);
    assert.equal(toolCallPath("write", undefined), undefined);
  });
});

// ---------------------------------------------------------------------------
// Posting: headers, body, confinement scope, failure handling.
// ---------------------------------------------------------------------------

describe("avcRecord posting", () => {
  it("posts JSON with bearer token and x-confine scope", async () => {
    const seen: { url: string; init: RequestInit }[] = [];
    const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
      seen.push({ url: String(url), init: init ?? {} });
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as typeof fetch;

    const ok = await avcRecord(
      {
        runnerUrl: "http://runner:7000",
        runnerToken: "secret-token",
        scopeOf: () => ({ folder: "team", orchestrator: false }),
        fetchImpl,
      },
      {
        conversationId: "conv-1",
        workspace: "/workspace/team",
        entryId: "entry-asst",
        toolCallId: "call_write_1",
        toolName: "write",
        path: "notes/todo.md",
      },
    );
    assert.equal(ok, true);
    assert.equal(seen.length, 1);
    assert.equal(seen[0]?.url, "http://runner:7000/v1/avc/record");
    const headers = seen[0]?.init.headers as Record<string, string>;
    assert.equal(headers.authorization, "Bearer secret-token");
    assert.equal(headers["x-confine"], JSON.stringify({ folder: "team", orchestrator: false }));
    const body = JSON.parse(String(seen[0]?.init.body)) as Record<string, unknown>;
    assert.equal(body.conversationId, "conv-1");
    assert.equal(body.toolCallId, "call_write_1");
    assert.equal(body.path, "notes/todo.md");
  });

  it("does nothing when disabled for the conversation", async () => {
    let calls = 0;
    const fetchImpl = (async () => {
      calls++;
      return new Response("{}", { status: 200 });
    }) as typeof fetch;
    const ok = await avcRecord(
      { runnerUrl: "http://runner:7000", runnerToken: "t", enabled: () => false, fetchImpl },
      { conversationId: "c", workspace: "/workspace", entryId: "e", toolCallId: "x", toolName: "bash" },
    );
    assert.equal(ok, false);
    assert.equal(calls, 0);
  });

  it("reports failure instead of throwing when fetch rejects", async () => {
    const errors: string[] = [];
    const fetchImpl = (async () => {
      throw new Error("connection refused");
    }) as typeof fetch;
    const ok = await avcRecord(
      {
        runnerUrl: "http://runner:7000",
        runnerToken: "t",
        fetchImpl,
        onError: (m) => errors.push(m),
      },
      { conversationId: "c", workspace: "/workspace", entryId: "e", toolCallId: "x", toolName: "bash" },
    );
    assert.equal(ok, false);
    assert.equal(errors.length, 1);
    assert.match(errors[0] ?? "", /connection refused/);
  });

  it("reports failure on a non-200 response", async () => {
    const errors: string[] = [];
    const fetchImpl = (async () => new Response("nope", { status: 501 })) as typeof fetch;
    const ok = await avcRecord(
      {
        runnerUrl: "http://runner:7000",
        runnerToken: "t",
        fetchImpl,
        onError: (m) => errors.push(m),
      },
      { conversationId: "c", workspace: "/workspace", entryId: "e", toolCallId: "x", toolName: "bash" },
    );
    assert.equal(ok, false);
    assert.match(errors[0] ?? "", /501/);
  });

  it("posts ensure JSON with bearer token and x-confine scope", async () => {
    const seen: { url: string; init: RequestInit }[] = [];
    const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
      seen.push({ url: String(url), init: init ?? {} });
      return new Response(JSON.stringify({ ok: true, created: true }), { status: 200 });
    }) as typeof fetch;
    const ok = await avcEnsureWorkspace(
      {
        runnerUrl: "http://runner:7000",
        runnerToken: "secret-token",
        scopeOf: () => ({ folder: "pdw-chat-1", orchestrator: false }),
        fetchImpl,
      },
      { conversationId: "conv-1", workspace: "/workspace/pdw-chat-1" },
    );
    assert.equal(ok, true);
    assert.equal(seen.length, 1);
    assert.equal(seen[0]?.url, "http://runner:7000/v1/avc/ensure");
    const headers = seen[0]?.init.headers as Record<string, string>;
    assert.equal(headers.authorization, "Bearer secret-token");
    assert.equal(headers["x-confine"], JSON.stringify({ folder: "pdw-chat-1", orchestrator: false }));
    const body = JSON.parse(String(seen[0]?.init.body)) as Record<string, unknown>;
    assert.equal(body.conversationId, "conv-1");
    assert.equal(body.workspace, "/workspace/pdw-chat-1");
  });

  it("ensure does nothing when disabled for the conversation", async () => {
    let calls = 0;
    const fetchImpl = (async () => {
      calls++;
      return new Response("{}", { status: 200 });
    }) as typeof fetch;
    const ok = await avcEnsureWorkspace(
      { runnerUrl: "http://runner:7000", runnerToken: "t", enabled: () => false, fetchImpl },
      { conversationId: "c", workspace: "/workspace/pdw-chat-1" },
    );
    assert.equal(ok, false);
    assert.equal(calls, 0);
  });
});

describe("avcExtension", () => {
  it("is named avc with generation hooks", () => {
    const ext = avcExtension({ runnerUrl: "http://runner:7000", runnerToken: "t" });
    assert.equal(ext.name, AVC_EXTENSION);
    const gen = ext.hooks?.find((h) => {
      const handlers = (h as { handlers?: Record<string, unknown> }).handlers;
      return typeof handlers?.afterTools === "function";
    });
    assert.ok(gen, "expected a generation hook registration");
    const handlers = (gen as { handlers: Record<string, unknown> }).handlers;
    assert.equal(typeof handlers.afterTools, "function");
    assert.equal(typeof handlers.afterRun, "function");
    assert.equal(typeof handlers.beforeRequest, "function");
  });
});
