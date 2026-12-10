/**
 * avc Pi extension (T1.9, docs/AGENT-VCS.md).
 *
 * Records file changes made by Pi tool calls into the avc store:
 *
 *   write/edit tool call finishes -> `avc record <path> --session S --entry E --tool <name> --call <id>`
 *   any other tool call finishes  -> same, with no paths (whole-tree check)
 *   turn ends                     -> `avc snapshot --session S --entry E`
 *
 * API names verified against the installed
 * `@earendil-works/pi-coding-agent` 1.9.0 (`docs/extensions.md` and
 * `dist/core/extensions/types.d.ts`):
 *
 *   - tool finished:  `tool_execution_end` event
 *     `{ toolCallId, toolName, result, isError }`; the call's arguments
 *     are captured earlier from `tool_execution_start`
 *     `{ toolCallId, toolName, args }`.
 *   - turn ended:     `turn_end` event `{ turnIndex, messageEntryId, ... }`;
 *     `messageEntryId` is the session entry id of the assistant message.
 *   - session id:     `ctx.sessionManager.getSessionId()`.
 *   - entry id:       the session entry whose assistant message contains
 *     the tool call, found by scanning `ctx.sessionManager.getEntries()`
 *     for a `message` entry carrying `toolCallId`; falls back to
 *     `ctx.sessionManager.getLeafId()`, then to the tool call id itself.
 *
 * The extension never changes tool results and never stops the agent:
 * every avc call runs via `execFile` (no shell) with a 30-second timeout,
 * calls for the workspace run one at a time through a promise queue, and
 * failures are appended to `~/.pi/agent/avc-extension.log`. When
 * `AVC_WORKSPACE` is unset (or the avc binary is not found) the extension
 * logs one warning at startup and otherwise stays out of the way.
 *
 * Environment: `AVC_WORKSPACE` (workspace mount path, required),
 * `AVC_BIN` (avc binary, default `avc`), plus whatever the avc CLI needs
 * (`AVC_STORE`, optionally `AVCD_SOCKET`/`AVCD_TOKEN`).
 */

import { execFile } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import type {
  ExtensionAPI,
  ExtensionContext,
  ToolExecutionEndEvent,
  ToolExecutionStartEvent,
  TurnEndEvent,
} from "@earendil-works/pi-coding-agent";

export interface AvcExecOptions {
  cwd: string;
  timeout: number;
  maxBuffer: number;
  env: NodeJS.ProcessEnv;
}

export type AvcExecFile = (
  bin: string,
  args: string[],
  opts: AvcExecOptions,
) => Promise<{ stdout: string; stderr: string }>;

export interface AvcExtensionDeps {
  env?: NodeJS.ProcessEnv;
  execFileImpl?: AvcExecFile;
  logFile?: string;
  binExists?: (bin: string) => boolean;
  timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_BUFFER_BYTES = 10 * 1024 * 1024;

function defaultExecFile(
  bin: string,
  args: string[],
  opts: AvcExecOptions,
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolvePromise, rejectPromise) => {
    execFile(
      bin,
      args,
      {
        cwd: opts.cwd,
        timeout: opts.timeout,
        maxBuffer: opts.maxBuffer,
        env: opts.env,
      },
      (error, stdout, stderr) => {
        if (error !== null) {
          rejectPromise(error);
          return;
        }
        resolvePromise({ stdout: String(stdout), stderr: String(stderr) });
      },
    );
  });
}

function defaultBinExists(bin: string, env: NodeJS.ProcessEnv): boolean {
  if (bin.includes("/") || bin.includes("\\")) {
    return existsSync(bin);
  }
  const pathValue = env.PATH ?? "";
  for (const dir of pathValue.split(sep)) {
    if (dir !== "" && existsSync(join(dir, bin))) return true;
  }
  return false;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Workspace-relative path for a write/edit call, or [] when not applicable. */
export function recordPathsFor(
  toolName: string,
  args: unknown,
  cwd: string,
  workspaceRoot: string,
): string[] {
  if (toolName !== "write" && toolName !== "edit") return [];
  const pathValue =
    args !== null && typeof args === "object"
      ? (args as { path?: unknown }).path
      : undefined;
  if (typeof pathValue !== "string" || pathValue === "") return [];
  const absolute = resolve(cwd, pathValue);
  const rel = relative(workspaceRoot, absolute);
  if (rel === "" || rel === ".." || rel.startsWith(`..${sep}`) || rel.startsWith(sep)) {
    return [];
  }
  return [rel.split(sep).join("/")];
}

export function registerAvcExtension(pi: ExtensionAPI, deps: AvcExtensionDeps = {}): void {
  const env = deps.env ?? process.env;
  const logFile =
    deps.logFile ?? join(homedir(), ".pi", "agent", "avc-extension.log");
  const exec = deps.execFileImpl ?? defaultExecFile;
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  let logDirReady = false;
  const log = (message: string): void => {
    try {
      if (!logDirReady) {
        mkdirSync(dirname(logFile), { recursive: true });
        logDirReady = true;
      }
      appendFileSync(logFile, `${new Date().toISOString()} ${message}\n`, "utf8");
    } catch {
      // Logging must never disturb the agent.
    }
  };

  const workspaceValue = (env.AVC_WORKSPACE ?? "").trim();
  if (workspaceValue === "") {
    log("avc-extension: AVC_WORKSPACE is not set; avc recording disabled");
    return;
  }
  const workspaceRoot = resolve(workspaceValue);
  const bin = (env.AVC_BIN ?? "").trim() || "avc";
  const binExists = deps.binExists ?? ((candidate) => defaultBinExists(candidate, env));
  if (!binExists(bin)) {
    log(`avc-extension: avc binary not found (${bin}); avc recording disabled`);
    return;
  }

  // One avc call at a time, in order, for this workspace.
  let tail: Promise<void> = Promise.resolve();
  const enqueue = (task: () => Promise<void>): Promise<void> => {
    const run = tail.then(task, task);
    tail = run.catch(() => undefined);
    return run;
  };

  const runAvc = async (args: string[]): Promise<void> => {
    try {
      await exec(bin, args, {
        cwd: workspaceRoot,
        timeout: timeoutMs,
        maxBuffer: MAX_BUFFER_BYTES,
        env,
      });
    } catch (error) {
      log(`avc-extension: avc ${args.join(" ")} failed: ${errorMessage(error)}`);
    }
  };

  const sessionIdOf = (ctx: ExtensionContext): string | null => {
    try {
      const sessionId = ctx.sessionManager?.getSessionId?.();
      return typeof sessionId === "string" && sessionId !== "" ? sessionId : null;
    } catch {
      return null;
    }
  };

  const entryIdForToolCall = (ctx: ExtensionContext, toolCallId: string): string => {
    try {
      const entries = (ctx.sessionManager?.getEntries?.() ?? []) as unknown[];
      for (let i = entries.length - 1; i >= 0; i -= 1) {
        const entry = entries[i] as {
          type?: unknown;
          id?: unknown;
          message?: { content?: unknown } | null;
        } | null;
        if (entry === null || typeof entry !== "object" || entry.type !== "message") continue;
        const content = entry.message?.content;
        if (!Array.isArray(content)) continue;
        const hit = content.some(
          (part) =>
            part !== null &&
            typeof part === "object" &&
            (part as { type?: unknown }).type === "toolCall" &&
            (part as { id?: unknown }).id === toolCallId,
        );
        if (hit && typeof entry.id === "string") return entry.id;
      }
    } catch {
      // fall through to the leaf id
    }
    try {
      const leaf = ctx.sessionManager?.getLeafId?.();
      if (typeof leaf === "string" && leaf !== "") return leaf;
    } catch {
      // fall through to the tool call id
    }
    return toolCallId;
  };

  const cwdOf = (ctx: ExtensionContext): string => {
    const cwd = (ctx as { cwd?: unknown }).cwd;
    if (typeof cwd === "string" && cwd !== "") return cwd;
    try {
      const sessionCwd = ctx.sessionManager?.getCwd?.();
      if (typeof sessionCwd === "string" && sessionCwd !== "") return sessionCwd;
    } catch {
      // fall through
    }
    return process.cwd();
  };

  const flag = (argv: string[], name: string, value: string | null): void => {
    if (value !== null && value !== "") argv.push(name, value);
  };

  // Arguments are only available before execution; remember them by call id.
  const pendingArgs = new Map<string, unknown>();
  pi.on("tool_execution_start", (event: ToolExecutionStartEvent) => {
    pendingArgs.set(event.toolCallId, event.args);
  });

  pi.on("tool_execution_end", async (event: ToolExecutionEndEvent, ctx: ExtensionContext) => {
    await enqueue(async () => {
      const args = pendingArgs.get(event.toolCallId);
      pendingArgs.delete(event.toolCallId);
      const argv = [
        "record",
        ...recordPathsFor(event.toolName, args, cwdOf(ctx), workspaceRoot),
      ];
      flag(argv, "--session", sessionIdOf(ctx));
      argv.push("--entry", entryIdForToolCall(ctx, event.toolCallId));
      argv.push("--tool", event.toolName, "--call", event.toolCallId);
      await runAvc(argv);
    });
  });

  pi.on("turn_end", async (event: TurnEndEvent, ctx: ExtensionContext) => {
    await enqueue(async () => {
      const argv = ["snapshot"];
      flag(argv, "--session", sessionIdOf(ctx));
      argv.push("--entry", event.messageEntryId);
      await runAvc(argv);
    });
  });
}

export default function avcExtension(pi: ExtensionAPI): void {
  registerAvcExtension(pi);
}
