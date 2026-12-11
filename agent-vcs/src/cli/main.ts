#!/usr/bin/env node
/**
 * avc command line (docs/AGENT-VCS.md, Interfaces).
 *
 * T1.1 scaffold: every command from the interface table is registered with
 * its documented options. Actions are placeholders (validate configuration
 * AVC_STORE, then report not-implemented) until their phase task lands;
 * `init-store` is real since T1.2. Each phase task replaces its command's
 * placeholder with the real implementation.
 * Errors always print as one stderr line `avc: <code>: <message>` and exit
 * with the code's exit status (1 usage, 2 not found, 3 conflict, 4 test
 * failure, 5 internal).
 */
import { join } from "node:path";
import { Command, CommanderError } from "commander";
import pkg from "../../package.json" with { type: "json" };
import { readConfig, requireGitWorktree, requireStore, requireTestCmd } from "../core/config.js";
import { createWorkspaceRemote, syncMainRemote } from "../core/avcdClient.js";
import { initStore, openStoreDatabase } from "../core/db.js";
import {
  AvcError,
  conflictError,
  formatAvcError,
  internalError,
  usageError,
} from "../core/errors.js";
import { createSnapshotAsync, recordChangesAsync, workspaceStatus } from "../core/record.js";
import {
  formatLandingText,
  getLanding,
  landingToJson,
  submitLanding,
  waitForLanding,
  type LandingRow,
} from "../core/land.js";
import { restoreWorkspace } from "../core/restore.js";
import { runWorkerLoop, runWorkerOnce } from "../core/worker.js";
import { rebaseWorkspace } from "../core/rebase.js";
import { exportMain } from "../core/gitexport.js";
import type { AdvanceHooks } from "../core/advance.js";
import { whyLine } from "../core/why.js";
import { diffSnapshots, listOperations, operationsForPath, showOperation, type OperationRow } from "../core/history.js";
import { abandonWorkspace, createWorkspace, importTree, listWorkspaceRows, resolveWorkspace } from "../core/workspaces.js";

type Action = (this: Command, ...args: unknown[]) => void;

/** Scaffold handler: config must be readable, then not implemented yet. */
function placeholder(commandName: string): Action {
  return (() => {
    const cfg = readConfig();
    requireStore(cfg);
    throw internalError(
      `command not implemented yet: ${commandName} (see docs/AGENT-VCS.md)`,
    );
  }) as unknown as Action;
}

function addJson(cmd: Command): Command {
  return cmd.option("--json", "print exactly one JSON object on stdout");
}

function addWs(cmd: Command): Command {
  return cmd.option("--ws <name>", "workspace name (path from the database)");
}

function formatOperationLine(op: OperationRow): string {
  const tool = op.tool_name ? ` tool=${op.tool_name}` : "";
  return `#${op.id} ${op.kind} ${op.path} ${op.actor} ${op.ts}${tool}`;
}

export function buildProgram(): Command {
  const program = new Command();
  // Errors are reported by main() as one `avc: <code>: <message>` line;
  // suppress commander's own stderr text (help/version still print).
  program.configureOutput({ writeErr: () => undefined });
  program
    .name("avc")
    .description("Agent VCS: edit-level history for coding agents")
    .version(pkg.version);

  addJson(program.command("init-store").description("create the store, blobs/, tmp/ and the database"))
    .action((options: { json?: boolean }) => {
      const store = requireStore(readConfig());
      const result = initStore(store);
      if (options.json) {
        console.log(JSON.stringify({ store: result.store, schemaVersion: result.schemaVersion }));
      } else {
        console.log(`store initialized at ${result.store} (schema ${result.schemaVersion})`);
      }
    });

  addJson(program.command("import").description("scan a directory as the first snapshot of main")
    .argument("<dir>").option("--force", "replace main if it exists")
    .option("--git-sha <sha>", "git sha this snapshot came from (recorded; see T3.6)"))
    .action((dir: string, options: { json?: boolean; force?: boolean; gitSha?: string }) => {
      const cfg = readConfig();
      const store = requireStore(cfg);
      const result = importTree(store, dir, {
        ...(options.force === true ? { force: true } : {}),
        ...(options.gitSha ? { gitSha: options.gitSha } : {}),
        maxFileBytes: cfg.maxFileBytes,
      });
      if (options.json) {
        console.log(JSON.stringify(result));
      } else {
        console.log(`main snapshot ${result.snapshotId}: ${result.fileCount} files from ${result.dir}`);
      }
    });

  const ws = program.command("ws").description("workspaces");
  addJson(ws.command("create").description("register a workspace based on current main")
    .argument("<name>").option("--actor <a>", "actor for the workspace (default: AVC_ACTOR or $USER)")
    .option("--path <dir>", "directory to materialize into (default: ./<name>; ignored for avcd workspaces)"))
    .action(async (name: string, options: { json?: boolean; actor?: string; path?: string }) => {
      const cfg = readConfig();
      const actor = options.actor ?? cfg.actor;
      if (cfg.avcdSocket !== null) {
        if (cfg.avcdToken === null || cfg.avcdToken === "") {
          throw usageError("AVCD_TOKEN is not set (required with AVCD_SOCKET)");
        }
        const remote = await createWorkspaceRemote(cfg.avcdSocket, cfg.avcdToken, {
          name,
          actor,
        });
        if (options.json) {
          console.log(JSON.stringify({
            name: remote.name,
            path: remote.path,
            baseSnapshotId: remote.baseSnapshotId,
            snapshotId: remote.snapshotId,
            fileCount: remote.fileCount,
          }));
        } else {
          console.log(`workspace ${remote.name} at ${remote.path} (base ${remote.baseSnapshotId}, ${remote.fileCount} files)`);
        }
        return;
      }
      const store = requireStore(cfg);
      const result = createWorkspace(store, { name, actor, path: options.path ?? join(process.cwd(), name) });
      if (options.json) {
        console.log(JSON.stringify({
          name: result.workspace.name,
          path: result.workspace.path,
          baseSnapshotId: result.baseSnapshotId,
          snapshotId: result.snapshotId,
          fileCount: result.fileCount,
        }));
      } else {
        console.log(`workspace ${result.workspace.name} at ${result.workspace.path} (base ${result.baseSnapshotId}, ${result.fileCount} files)`);
      }
    });
  addJson(ws.command("list").description("list workspaces"))
    .action((options: { json?: boolean }) => {
      const store = requireStore(readConfig());
      const db = openStoreDatabase(store);
      try {
        const rows = listWorkspaceRows(db);
        if (options.json) {
          console.log(JSON.stringify(rows));
        } else {
          for (const r of rows) console.log(`${r.name}\t${r.status}\t${r.path}\tbase=${r.base_snapshot_id}`);
        }
      } finally { db.close(); }
    });
  addJson(ws.command("abandon").description("mark a workspace abandoned")
    .argument("<name>"))
    .action((name: string, options: { json?: boolean }) => {
      const result = abandonWorkspace(requireStore(readConfig()), name);
      if (options.json) console.log(JSON.stringify(result));
      else console.log(`workspace ${result.name} abandoned`);
    });

  addWs(addJson(program.command("record").description("record file changes as operations")
    .argument("[paths...]").option("--session <s>").option("--entry <e>")
    .option("--tool <t>").option("--call <c>")))
    .action(async (paths: string[], options: { json?: boolean; ws?: string; session?: string; entry?: string; tool?: string; call?: string }) => {
      const cfg = readConfig();
      const store = requireStore(cfg);
      const resolved = resolveWorkspace(store, { wsName: options.ws ?? null });
      const result = await recordChangesAsync(store, resolved.path, resolved.workspace, paths ?? [], {
        actor: cfg.actor,
        sessionId: options.session ?? null,
        entryId: options.entry ?? null,
        toolName: options.tool ?? null,
        toolCallId: options.call ?? null,
        maxFileBytes: cfg.maxFileBytes,
        avcdSocket: cfg.avcdSocket,
        avcdToken: cfg.avcdToken,
      });
      if (options.json) {
        console.log(JSON.stringify({ workspace: resolved.name, operations: result.operations, oversize: result.oversize }));
      } else if (result.operations.length === 0) {
        console.log("no changes");
      } else {
        for (const op of result.operations) console.log(`op ${op.id}: ${op.kind} ${op.path}`);
      }
    });

  addWs(addJson(program.command("snapshot").description("record, then save the tree as a snapshot")
    .option("--label <l>").option("--session <s>").option("--entry <e>")))
    .action(async (options: { json?: boolean; ws?: string; label?: string; session?: string; entry?: string }) => {
      const cfg = readConfig();
      const store = requireStore(cfg);
      const resolved = resolveWorkspace(store, { wsName: options.ws ?? null });
      const result = await createSnapshotAsync(store, resolved.path, resolved.workspace, {
        actor: cfg.actor,
        label: options.label ?? null,
        sessionId: options.session ?? null,
        entryId: options.entry ?? null,
        maxFileBytes: cfg.maxFileBytes,
        avcdSocket: cfg.avcdSocket,
        avcdToken: cfg.avcdToken,
      });
      if (options.json) {
        console.log(JSON.stringify({ workspace: resolved.name, snapshotId: result.snapshotId, created: result.created, manifestHash: result.manifestHash, operations: result.operations }));
      } else {
        console.log(`snapshot ${result.snapshotId}${result.created ? "" : " (unchanged)"}`);
      }
    });

  addWs(addJson(program.command("status").description("list files changed since the last record")))
    .action((options: { json?: boolean; ws?: string }) => {
      const cfg = readConfig();
      const store = requireStore(cfg);
      const resolved = resolveWorkspace(store, { wsName: options.ws ?? null });
      const changes = workspaceStatus(store, resolved.path, resolved.workspace, { maxFileBytes: cfg.maxFileBytes });
      if (options.json) {
        console.log(JSON.stringify({ workspace: resolved.name, changes }));
      } else if (changes.length === 0) {
        console.log("clean");
      } else {
        for (const c of changes) console.log(`${c.kind} ${c.path}`);
      }
    });

  addJson(program.command("log").description("list operations, newest first")
    .option("--path <p>").option("--session <s>").option("--actor <a>")
    .option("--limit <n>"))
    .action((options: { json?: boolean; path?: string; session?: string; actor?: string; limit?: string }) => {
      const store = requireStore(readConfig());
      let limit: number | null = null;
      if (options.limit !== undefined) {
        limit = Number(options.limit);
        if (!Number.isSafeInteger(limit) || limit <= 0) {
          throw usageError(`--limit must be a positive integer, got ${JSON.stringify(options.limit)}`);
        }
      }
      const operations = listOperations(store, {
        path: options.path ?? null,
        sessionId: options.session ?? null,
        actor: options.actor ?? null,
        limit,
      });
      if (options.json) console.log(JSON.stringify({ operations }));
      else for (const op of operations) console.log(formatOperationLine(op));
    });

  addJson(program.command("history").description("all operations on one path, oldest first")
    .argument("<path>"))
    .action((path: string, options: { json?: boolean }) => {
      const store = requireStore(readConfig());
      const operations = operationsForPath(store, path);
      if (options.json) console.log(JSON.stringify({ path, operations }));
      else for (const op of operations) console.log(formatOperationLine(op));
    });

  addJson(program.command("show").description("one operation's details plus a unified diff")
    .argument("<op-id>"))
    .action((opId: string, options: { json?: boolean }) => {
      const store = requireStore(readConfig());
      if (!/^\d+$/.test(opId) || Number(opId) < 1) {
        throw usageError(`invalid operation id ${JSON.stringify(opId)}`);
      }
      const result = showOperation(store, Number(opId));
      if (options.json) {
        console.log(JSON.stringify(result));
      } else {
        const op = result.operation;
        console.log(`operation ${op.id}: ${op.kind} ${op.path}`);
        console.log(`actor: ${op.actor}`);
        console.log(`ts: ${op.ts}`);
        console.log(`mode: ${op.mode ?? "-"}`);
        console.log(`old: ${op.old_hash ?? "-"}`);
        console.log(`new: ${op.new_hash ?? "-"}`);
        console.log(
          `source: ${op.source}` +
            (op.session_id ? ` session=${op.session_id}` : "") +
            (op.entry_id ? ` entry=${op.entry_id}` : "") +
            (op.tool_name ? ` tool=${op.tool_name}` : "") +
            (op.tool_call_id ? ` call=${op.tool_call_id}` : ""),
        );
        if (result.diff !== "") process.stdout.write(result.diff);
        else console.log("(no content change)");
      }
    });

  addJson(program.command("diff").description("diff between two snapshots (main is accepted)")
    .argument("<snap-a>").argument("<snap-b>").option("--stat"))
    .action((snapA: string, snapB: string, options: { json?: boolean; stat?: boolean }) => {
      const store = requireStore(readConfig());
      const result = diffSnapshots(store, snapA, snapB);
      if (options.json) {
        console.log(JSON.stringify(result));
      } else if (options.stat === true) {
        for (const f of result.files) console.log(`${f.path} +${f.insertions} -${f.deletions}`);
        console.log(
          `${result.stat.filesChanged} file(s) changed, ${result.stat.insertions} insertions(+), ${result.stat.deletions} deletions(-)`,
        );
      } else if (result.files.length === 0) {
        console.log("no differences");
      } else {
        for (const f of result.files) process.stdout.write(f.diff);
      }
    });

  addWs(addJson(program.command("why").description("the operation that last wrote <path>:<line>")
    .argument("<path:line>")))
    .action((arg: string, options: { json?: boolean; ws?: string }) => {
      const cfg = readConfig();
      const store = requireStore(cfg);
      const resolved = resolveWorkspace(store, { wsName: options.ws ?? null });
      const result = whyLine(store, resolved.path, resolved.workspace, arg, {
        actor: cfg.actor,
        maxFileBytes: cfg.maxFileBytes,
      });
      if (options.json) {
        console.log(JSON.stringify({ workspace: resolved.name, ...result }));
      } else if (result.operation !== null) {
        const op = result.operation;
        console.log(`${result.path}:${result.line}: ${result.content}`);
        console.log(
          `operation #${op.id}: ${op.kind} ${op.path} by ${op.actor} at ${op.ts}` +
            (op.session_id ? ` session=${op.session_id}` : "") +
            (op.entry_id ? ` entry=${op.entry_id}` : "") +
            (op.tool_name ? ` tool=${op.tool_name}` : "") +
            (op.tool_call_id ? ` call=${op.tool_call_id}` : ""),
        );
      } else {
        console.log(`${result.path}:${result.line}: ${result.content}`);
        console.log(`from base snapshot ${result.baseSnapshotId}`);
      }
    });

  addWs(addJson(program.command("restore").description("write files from a snapshot into the workspace")
    .requiredOption("--snapshot <id>").argument("[paths...]")))
    .action((paths: string[], options: { json?: boolean; ws?: string; snapshot: string }) => {
      const cfg = readConfig();
      const store = requireStore(cfg);
      const resolved = resolveWorkspace(store, { wsName: options.ws ?? null });
      const result = restoreWorkspace(store, resolved.path, resolved.workspace, options.snapshot, paths ?? [], {
        actor: cfg.actor,
        maxFileBytes: cfg.maxFileBytes,
      });
      if (options.json) {
        console.log(JSON.stringify({
          workspace: resolved.name,
          snapshotId: result.snapshotId,
          restoredPaths: result.restoredPaths,
          operations: result.operations,
        }));
      } else if (result.restoredPaths.length === 0) {
        console.log("nothing to restore");
      } else {
        console.log(`snapshot ${result.snapshotId}`);
        for (const p of result.restoredPaths) console.log(`restored ${p}`);
      }
    });

  const landCmd = addWs(addJson(program.command("land").description("snapshot and queue a landing")));
  landCmd.action(async (options: { json?: boolean; ws?: string }) => {
    const cfg = readConfig();
    const store = requireStore(cfg);
    const resolved = resolveWorkspace(store, { wsName: options.ws ?? null });
    const result = await submitLanding(store, resolved.path, resolved.workspace, {
      actor: cfg.actor,
      maxFileBytes: cfg.maxFileBytes,
      avcdSocket: cfg.avcdSocket,
      avcdToken: cfg.avcdToken,
    });
    if (result.kind === "nothing-to-land") {
      if (options.json) {
        console.log(JSON.stringify({
          workspace: resolved.workspace.name,
          nothingToLand: true,
          snapshotId: result.snapshotId,
        }, null, 2));
      } else {
        console.log("nothing to land");
      }
      return;
    }
    if (options.json) {
      console.log(JSON.stringify(landingToJson(store, result.landing), null, 2));
    } else {
      console.log(formatLandingText(store, result.landing));
    }
  });

  const landStatusCmd = addJson(program.command("land-status").description("a landing's status")
    .argument("[id]").option("--wait", "block until landed, conflict or failed"));
  landStatusCmd.action(async (idArg: string | undefined, options: { json?: boolean; wait?: boolean }) => {
    const cfg = readConfig();
    const store = requireStore(cfg);
    let id: number | undefined;
    if (idArg !== undefined) {
      id = Number(idArg);
      if (!Number.isInteger(id) || id <= 0) {
        throw usageError(`invalid landing id: ${idArg}`);
      }
    }
    let landing: LandingRow;
    if (options.wait) {
      landing = await waitForLanding(store, id);
    } else {
      const db = openStoreDatabase(store);
      try {
        landing = getLanding(db, id);
      } finally {
        db.close();
      }
    }
    if (options.json) {
      console.log(JSON.stringify(landingToJson(store, landing), null, 2));
    } else {
      console.log(formatLandingText(store, landing));
    }
  });

  const rebaseCmd = addWs(addJson(program.command("rebase").description("merge current main into the workspace (Phase 3)")));
  rebaseCmd.action((options: { json?: boolean; ws?: string }) => {
    const cfg = readConfig();
    const store = requireStore(cfg);
    const resolved = resolveWorkspace(store, { wsName: options.ws ?? null });
    const result = rebaseWorkspace(store, resolved.path, resolved.workspace, {
      actor: cfg.actor,
      maxFileBytes: cfg.maxFileBytes,
      avcdSocket: cfg.avcdSocket,
      avcdToken: cfg.avcdToken,
    });
    if (options.json) {
      console.log(JSON.stringify({
        workspace: resolved.workspace.name,
        baseSnapshotId: result.baseSnapshotId,
        conflicts: result.conflicts,
        operations: result.operations,
      }, null, 2));
    } else {
      for (const c of result.conflicts) {
        console.log(`conflict ${c.reason} ${c.path}`);
      }
      if (result.conflicts.length === 0) {
        console.log(`rebased ${resolved.workspace.name} onto main snapshot ${result.baseSnapshotId}`);
      }
    }
    if (result.conflicts.length > 0) {
      throw conflictError(
        `rebase conflicts: ${result.conflicts.map((c) => c.path).join(", ")}`,
        "rebase_conflict",
      );
    }
  });

  addJson(program.command("worker").description("run the landing worker (Phase 3)")
    .option("--once", "handle at most one landing"))
    .action(async (options: { once?: boolean; json?: boolean }) => {
      const cfg = readConfig();
      const store = requireStore(cfg);
      const testCmd = requireTestCmd(cfg);
      const hooks: AdvanceHooks = {};
      if (cfg.avcdSocket) {
        const socket = cfg.avcdSocket;
        const token = cfg.avcdToken;
        hooks.syncMain = async () => {
          await syncMainRemote(socket, token);
        };
      }
      if (cfg.gitWorktree) {
        const wt = cfg.gitWorktree;
        hooks.exportGit = () => {
          exportMain(store, wt, { actor: cfg.actor });
        };
      }
      const workerOpts = {
        testCmd,
        testTimeoutSec: cfg.testTimeoutSec,
        avcdSocket: cfg.avcdSocket,
        avcdToken: cfg.avcdToken,
        hooks,
      };
      if (options.once) {
        const res = await runWorkerOnce(store, workerOpts);
        if (options.json) {
          console.log(JSON.stringify(res, null, 2));
        } else {
          console.log(
            res.processed ? `landing #${res.landingId}: ${res.status}` : "no queued landings",
          );
        }
      } else {
        await runWorkerLoop(store, workerOpts);
      }
    });

  const gitExportCmd = addJson(program.command("git-export").description("export each main snapshot not yet in git as one commit (Phase 3)")
    .option("--push", "push after exporting")
    .option("--branch <name>", "branch to push to (default: current branch)"));
  gitExportCmd.action((options: { push?: boolean; branch?: string; json?: boolean }) => {
    const cfg = readConfig();
    const store = requireStore(cfg);
    const worktree = requireGitWorktree(cfg);
    const res = exportMain(store, worktree, {
      actor: cfg.actor,
      push: options.push === true,
      ...(options.branch !== undefined ? { branch: options.branch } : {}),
    });
    if (options.json) {
      console.log(JSON.stringify(res, null, 2));
    } else if (res.exported.length === 0) {
      console.log("nothing to export");
    } else {
      for (const e of res.exported) {
        console.log(`exported snapshot ${e.snapshotId} -> ${e.commitSha}${e.pushed ? " (pushed)" : ""}`);
      }
    }
  });

  return program;
}

export async function main(argv: string[] = process.argv): Promise<number> {
  const program = buildProgram();
  program.exitOverride();
  try {
    await program.parseAsync(argv);
    return 0;
  } catch (err) {
    if (err instanceof AvcError) {
      console.error(formatAvcError(err));
      return err.exitCode;
    }
    if (err instanceof CommanderError) {
      // --help/--version already printed by commander and exit 0.
      if (err.code === "commander.helpDisplayed" || err.code === "commander.version") {
        return 0;
      }
      const firstLine = (err.message || err.code).split("\n")[0]?.replace(/^error:\s*/, "") ?? err.code;
      console.error(formatAvcError(usageError(firstLine)));
      return 1;
    }
    const message = err instanceof Error ? err.message : String(err);
    console.error(formatAvcError(internalError(message)));
    return 5;
  }
}

const exitCode = await main();
process.exit(exitCode);
