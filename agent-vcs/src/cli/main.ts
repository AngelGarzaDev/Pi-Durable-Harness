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
import { Command, CommanderError } from "commander";
import pkg from "../../package.json" with { type: "json" };
import { readConfig, requireStore } from "../core/config.js";
import { initStore, openStoreDatabase } from "../core/db.js";
import {
  AvcError,
  formatAvcError,
  internalError,
  usageError,
} from "../core/errors.js";
import { createSnapshot, recordChanges, workspaceStatus } from "../core/record.js";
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
    .argument("<name>").requiredOption("--actor <a>", "actor for the workspace")
    .requiredOption("--path <dir>", "directory to materialize into"))
    .action((name: string, options: { json?: boolean; actor: string; path: string }) => {
      const store = requireStore(readConfig());
      const result = createWorkspace(store, { name, actor: options.actor, path: options.path });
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
    .action((paths: string[], options: { json?: boolean; ws?: string; session?: string; entry?: string; tool?: string; call?: string }) => {
      const cfg = readConfig();
      const store = requireStore(cfg);
      const resolved = resolveWorkspace(store, { wsName: options.ws ?? null });
      const result = recordChanges(store, resolved.path, resolved.workspace, paths ?? [], {
        actor: cfg.actor,
        sessionId: options.session ?? null,
        entryId: options.entry ?? null,
        toolName: options.tool ?? null,
        toolCallId: options.call ?? null,
        maxFileBytes: cfg.maxFileBytes,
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
    .action((options: { json?: boolean; ws?: string; label?: string; session?: string; entry?: string }) => {
      const cfg = readConfig();
      const store = requireStore(cfg);
      const resolved = resolveWorkspace(store, { wsName: options.ws ?? null });
      const result = createSnapshot(store, resolved.path, resolved.workspace, {
        actor: cfg.actor,
        label: options.label ?? null,
        sessionId: options.session ?? null,
        entryId: options.entry ?? null,
        maxFileBytes: cfg.maxFileBytes,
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
    .action(placeholder("log"));

  addJson(program.command("history").description("all operations on one path, oldest first")
    .argument("<path>"))
    .action(placeholder("history"));

  addJson(program.command("show").description("one operation's details plus a unified diff")
    .argument("<op-id>"))
    .action(placeholder("show"));

  addJson(program.command("diff").description("diff between two snapshots (main is accepted)")
    .argument("<snap-a>").argument("<snap-b>").option("--stat"))
    .action(placeholder("diff"));

  addWs(addJson(program.command("why").description("the operation that last wrote <path>:<line>")
    .argument("<path:line>")))
    .action(placeholder("why"));

  addWs(addJson(program.command("restore").description("write files from a snapshot into the workspace")
    .requiredOption("--snapshot <id>").argument("[paths...]")))
    .action(placeholder("restore"));

  addWs(addJson(program.command("land").description("snapshot and queue a landing (Phase 3)")))
    .action(placeholder("land"));

  addJson(program.command("land-status").description("a landing's status (Phase 3)")
    .argument("[id]").option("--wait", "block until landed, conflict or failed"))
    .action(placeholder("land-status"));

  addWs(addJson(program.command("rebase").description("merge current main into the workspace (Phase 3)")))
    .action(placeholder("rebase"));

  addJson(program.command("worker").description("run the landing worker (Phase 3)")
    .option("--once", "handle at most one landing"))
    .action(placeholder("worker"));

  addJson(program.command("git-export").description("export each main snapshot not yet in git as one commit (Phase 3)")
    .option("--push", "push after exporting"))
    .action(placeholder("git-export"));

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
