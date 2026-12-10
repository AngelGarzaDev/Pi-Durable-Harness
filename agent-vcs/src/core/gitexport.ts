/**
 * `avc git-export` (T3.6): replay every main snapshot that has no git
 * commit yet into the AVC_GIT_WORKTREE checkout, one commit per
 * snapshot, following parent links from current `main`. The worktree
 * must be clean and HEAD must be the last exported commit (an import
 * `--git-sha` counts as the first export), otherwise export stops.
 * With `--push`, pushes HEAD to origin and stamps `pushed_at`.
 */
import { execFileSync } from "node:child_process";
import type { DatabaseSync } from "node:sqlite";
import { openStoreDatabase } from "./db.js";
import { internalError, notFoundError, usageError } from "./errors.js";
import { diffManifests, type ManifestEntry } from "./manifest.js";
import { materialize, removeTrackedPath } from "./materialize.js";
import { withTx } from "./migrations.js";
import {
  entriesForSnapshot,
  getRef,
  getSnapshotOrThrow,
  nowIso,
  type SnapshotRow,
} from "./workspaces.js";

export interface ExportedCommit {
  snapshotId: number;
  commitSha: string;
  pushed: boolean;
}

export interface GitExportResult {
  exported: ExportedCommit[];
  head: string;
}

export interface GitExportOptions {
  actor: string;
  push?: boolean;
  branch?: string;
}

function errText(err: unknown): string {
  if (typeof err === "object" && err !== null && "stderr" in err) {
    const stderr = (err as { stderr?: unknown }).stderr;
    if (typeof stderr === "string" && stderr.trim() !== "") return stderr.trim();
    if (Buffer.isBuffer(stderr) && stderr.length > 0) return stderr.toString("utf8").trim();
  }
  return err instanceof Error ? err.message : String(err);
}

function git(worktree: string, args: readonly string[]): string {
  try {
    return execFileSync("git", ["-C", worktree, ...args], {
      encoding: "utf8",
      maxBuffer: 128 * 1024 * 1024,
    });
  } catch (err) {
    throw internalError(`git ${args[0] ?? ""} failed in ${worktree}: ${errText(err)}`);
  }
}

interface CommitMeta {
  subject: string;
  author: string;
  body: string;
}

function commitMeta(db: DatabaseSync, snap: SnapshotRow, fallbackActor: string): CommitMeta {
  const lines: string[] = [`snapshot: ${snap.id}`];
  const landMatch = /^land #(\d+)$/.exec(snap.label ?? "");
  let author = fallbackActor;
  let subject: string;
  if (landMatch) {
    const landingId = Number(landMatch[1]);
    let wsName = "unknown";
    const landing = db
      .prepare("SELECT workspace_id FROM landings WHERE id = ?")
      .get(landingId) as { workspace_id: number } | undefined;
    if (landing !== undefined) {
      const ws = db
        .prepare("SELECT name, actor FROM workspaces WHERE id = ?")
        .get(landing.workspace_id) as { name: string; actor: string } | undefined;
      if (ws !== undefined) {
        wsName = ws.name;
        author = ws.actor;
      }
    }
    subject = `avc: land ${wsName} (#${landingId})`;
    lines.push(`landing: #${landingId}`);
  } else if (snap.label === "import") {
    subject = "avc: import main";
  } else {
    subject = `avc: snapshot ${snap.id}`;
    if (snap.label) lines.push(`label: ${snap.label}`);
  }
  lines.push(`actor: ${author}`);
  if (snap.session_id) lines.push(`session: ${snap.session_id}`);
  if (snap.entry_id) lines.push(`entry: ${snap.entry_id}`);
  if (snap.last_op_id !== null) {
    let lo = 0;
    if (snap.parent_id !== null) {
      lo = getSnapshotOrThrow(db, snap.parent_id).last_op_id ?? 0;
    }
    lines.push(`operations: ${lo + 1}..${snap.last_op_id}`);
  }
  return { subject, author, body: lines.join("\n") };
}

export function exportMain(
  storeDir: string,
  worktree: string,
  opts: GitExportOptions,
): GitExportResult {
  const dirty = git(worktree, ["status", "--porcelain"]).trim();
  if (dirty !== "") {
    const first = dirty.split("\n").slice(0, 3).join("; ");
    throw usageError(`git worktree is not clean (${first}); refusing to export`);
  }
  let head = git(worktree, ["rev-parse", "HEAD"]).trim();

  const db = openStoreDatabase(storeDir);
  try {
    const mainRef = getRef(db, "main");
    if (mainRef === null) {
      throw notFoundError("ref main not found; import a tree first", "main_not_found");
    }

    // Main chain, current snapshot first, following parents to the root.
    const chain: SnapshotRow[] = [];
    const seen = new Set<number>();
    let cur: SnapshotRow | null = getSnapshotOrThrow(db, mainRef.snapshot_id);
    while (cur !== null) {
      if (seen.has(cur.id)) {
        throw internalError(`cycle in main snapshot chain at snapshot ${cur.id}`);
      }
      seen.add(cur.id);
      chain.push(cur);
      cur = cur.parent_id === null ? null : getSnapshotOrThrow(db, cur.parent_id);
    }

    const exportedRows = db
      .prepare("SELECT snapshot_id, commit_sha, pushed_at FROM git_exports")
      .all() as Array<{ snapshot_id: number; commit_sha: string; pushed_at: string | null }>;
    const exportedById = new Map(
      exportedRows.map((r) => [r.snapshot_id, { commitSha: r.commit_sha, pushedAt: r.pushed_at }]),
    );

    const lastExportedIdx = chain.findIndex((s) => exportedById.has(s.id));
    let pending: SnapshotRow[];
    if (lastExportedIdx >= 0) {
      const last = chain[lastExportedIdx]!;
      const expected = exportedById.get(last.id)!.commitSha;
      if (expected !== head) {
        throw usageError(
          `git HEAD ${head} is not the last exported commit ${expected} ` +
            `(snapshot ${last.id}); refusing to export`,
        );
      }
      pending = chain.slice(0, lastExportedIdx).reverse();
    } else {
      const meta = db
        .prepare("SELECT value FROM meta WHERE key = 'main_git_sha'")
        .get() as { value: string } | undefined;
      const rootSnap = chain[chain.length - 1]!;
      if (meta !== undefined && meta.value === head) {
        withTx(db, () => {
          db.prepare(
            "INSERT INTO git_exports (snapshot_id, commit_sha, pushed_at) VALUES (?, ?, NULL) " +
              "ON CONFLICT(snapshot_id) DO UPDATE SET commit_sha = excluded.commit_sha",
          ).run(rootSnap.id, head);
        });
        exportedById.set(rootSnap.id, { commitSha: head, pushedAt: null });
        pending = chain.slice(0, -1).reverse();
      } else {
        throw usageError(
          "no exported main snapshot recorded; import the tree with --git-sha <commit> first",
        );
      }
    }

    const exported: ExportedCommit[] = [];
    for (const snap of pending) {
      const parentEntries: ManifestEntry[] =
        snap.parent_id === null
          ? []
          : entriesForSnapshot(storeDir, getSnapshotOrThrow(db, snap.parent_id));
      const snapEntries = entriesForSnapshot(storeDir, snap);
      const diff = diffManifests(parentEntries, snapEntries);
      for (const del of diff.deleted) removeTrackedPath(worktree, del.path);
      materialize(storeDir, [...diff.added, ...diff.modified], worktree);
      git(worktree, ["add", "-A"]);
      const staged = git(worktree, ["status", "--porcelain"]).trim();
      if (staged !== "") {
        const meta = commitMeta(db, snap, opts.actor);
        git(worktree, [
          "-c", `user.name=${meta.author}`,
          "-c", `user.email=${meta.author}@avc.local`,
          "commit",
          "--author", `${meta.author} <${meta.author}@avc.local>`,
          "-m", meta.subject,
          "-m", meta.body,
        ]);
        head = git(worktree, ["rev-parse", "HEAD"]).trim();
      }
      withTx(db, () => {
        db.prepare(
          "INSERT INTO git_exports (snapshot_id, commit_sha, pushed_at) VALUES (?, ?, NULL) " +
            "ON CONFLICT(snapshot_id) DO UPDATE SET commit_sha = excluded.commit_sha",
        ).run(snap.id, head);
      });
      exported.push({ snapshotId: snap.id, commitSha: head, pushed: false });
    }

    if (opts.push === true) {
      const branch =
        opts.branch ?? git(worktree, ["rev-parse", "--abbrev-ref", "HEAD"]).trim();
      if (branch === "" || branch === "HEAD") {
        throw usageError("--push needs a branch (--branch or a checked-out branch)");
      }
      git(worktree, ["push", "origin", `HEAD:${branch}`]);
      const toMark = new Set<number>(exported.map((e) => e.snapshotId));
      for (const snap of chain) {
        const row = exportedById.get(snap.id);
        if (row !== undefined && row.pushedAt === null) toMark.add(snap.id);
      }
      // Rows inserted above are not in exportedById yet; exported ids cover them.
      if (toMark.size > 0) {
        const ts = nowIso();
        const placeholders = [...toMark].map(() => "?").join(", ");
        withTx(db, () => {
          db.prepare(
            `UPDATE git_exports SET pushed_at = ? WHERE snapshot_id IN (${placeholders})`,
          ).run(ts, ...toMark);
        });
      }
      for (const e of exported) e.pushed = true;
    }

    return { exported, head };
  } finally {
    db.close();
  }
}
