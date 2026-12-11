# Agent VCS: Implementation Plan

Dec 10, 2026 · @Ang

## Amendments from Phase 0 spikes (agent_a, 2026-12-10 — these override the plan text below where they conflict)

Read with docs/PLAN.md (Agent VCS item) and docs/NOTES.md. Proven against the installed stack in this repo and the htpc host (owner pool `faststore` was created for this project):

1. **Pi stack is `@earendil-works/pi-durable` 1.9.0** (no `@mariozechner/pi-coding-agent` here). Extensions are pi-durable `defineExtension` + `hook(ToolTask, { afterTool })` / `hook(GenerationTask, { afterTools })`, installed in the app process via the registry in `src/harness.ts`. There is no SessionId and no JSONL: the record key is **conversationId + assistant EntryId + toolCallId**, with result EntryIds available at `afterTools` per round (at `afterTool` the result entry is not committed yet). Sessions live in SQLite (`session.sqlite`).
2. **Recording topology in pi-durable-web:** the app container does not mount the workspace (runner does). An app-side extension captures ids/arguments/edit-diff intent; ground-truth filesystem effects of `bash` need runner-side snapshot/diff over the existing runner HTTP, correlated by toolCallId (runner calls carry no ids today — the integration tasks must thread them). The standalone `avc` CLI (Phase 1) is unchanged.
3. **SQLite via built-in `node:sqlite`** (Node 24), not `better-sqlite3` — the native-dependency question (E3) is dropped.
4. **ZFS on htpc is ready and delegated:** pool `faststore`, parent dataset `faststore/avc` (zstd, dedup off, atime off) at `/mnt/faststore/avc`; user `angel` holds broad delegation on it. Delegated create/snapshot/clone/diff work non-root (clone of a 5,000-file tree ≈ 0.014s, `zfs diff` ≈ 0.04s); **delegated mount does not work on this host** (SELinux permissive tested — not the cause), so **avcd runs as a root systemd service** on htpc, confined by its bearer token and `AVC_ZFS_PARENT` exactly as specced. Host setup gotchas (device perms `/dev/zfs` 0660 root:wheel via udev rule, invalid-permission `zfs allow` failures) are in docs/NOTES.md.
5. **Safety amendments** (full text in docs/PLAN.md): oversize-skip must not silently truncate a manifest; whole-tree `restore` must not delete untracked files; wider secret denylist; `.avc/state` loss recoverable from the DB; `record <path>` always hashes.
6. **Agent access to the htpc host — SSH as piagent (2026-12-10):** agents running inside the Pi Durable Web app (agent_d) reach this host only through the portal: GUI-configured SSH host `piagent@192.168.1.30` via portal `remote_exec` (portal owns its keypair in its `portal-state` volume; the user installs the portal public key into piagent's `authorized_keys` and pins the host key in the GUI). Host-side agents (agent_a) use the same rights locally. User `piagent` holds full ZFS delegation on pool `faststore` (explicit permission list incl. `allow` — this zfs build rejects the `all` keyword) and POSIX ACL `rwx` on `/mnt/faststore` and `/mnt/faststore/avc`; piagent is in group `wheel` for `/dev/zfs` (0660 root:wheel). Verified as piagent: writes in both mountpoints, create/snapshot/clone/destroy of child datasets. All Agent VCS ZFS work goes through this access on `/mnt/faststore`; delegated **mount** still refuses for non-root, so avcd-as-root (amendment 4) stands. Never use this path for TrueNAS or either production app stack. Setup details in docs/NOTES.md (2026-12-10 piagent entry) and docs/PLAN.md P0b addendum.
7. **Host testing uses the existing dataset as root (agent_d, 2026-12-10; overrides the T2.2 setup expectation for piagent-run tests):** `AVC_ZFS_PARENT=faststore/avc` is the existing dataset (mountpoint `/mnt/faststore/avc`, piagent `rwx` via ACL) and every test dataset is a subdataset of it. Freshly created subdatasets have root-owned mountpoint roots (`root:root 755`, no inherited ACL), so an avcd running as piagent (via the `sudo -n zfs` wrapper, `AVC_ZFS_BIN`) cannot write into a fresh `store`/`main`. Verified on htpc: a clone of a snapshot of `faststore/avc` inherits the root inode's ownership + ACLs and **is** piagent-writable. Test procedure: snapshot `faststore/avc`, clone it to `<parent>/store` and `<parent>/main` with those mountpoints (piagent, via wrapper); `avcd setup` then skips the existing datasets (idempotent) and creates only the `ws`/`test` holders; all workspace/test-tree clones inherit writable roots from `main@s<id>`. For a permanent (non-test) layout the owner may instead pre-create `store`/`main` once and `chown`/`setfacl` their mountpoint roots to piagent before the first snapshot — same inheritance. No sudoers helper needed. Also found by the host smoke: `zfs clone -o mountpoint=…` already mounts, so `Zfs.mount()` is idempotent (checks `mounted` first). End-to-end smoke passed on htpc (setup → import → sync → ws create → checkpoint-diff record = exactly the changed ops → abandon/DELETE → test-tree candidate diffs); see docs/STATE.md agent_d entries. Amendment 4's root systemd avcd remains the production option; piagent-run avcd is for host testing only.

8. **T1.9 Pi extension implemented; live hand-run blocked on htpc model setup (agent_d, 2026-12-10):** `agent-vcs/extension/pi/index.ts` is the standalone-Pi extension for the `avc` CLI topology: verified against installed `@earendil-works/pi-coding-agent` 1.9.0 types — `tool_execution_start` captures args by toolCallId, `tool_execution_end` runs `avc record` (write/edit path-scoped, other tools pathless), `turn_end` runs `avc snapshot`; entry id = the assistant-message entry containing the toolCallId (fallback leaf id, then toolCallId); `execFile` with no shell, 30s timeout, per-workspace promise queue, failures appended to `~/.pi/agent/avc-extension.log`; `AVC_WORKSPACE` unset or avc binary missing → one startup warning and no handlers. Unit tests (fake Pi API + fake exec) pass 10/10. Verified on htpc through Pi's own bundled jiti 2.7.0 loader: all three handlers register, a fake avc receives exactly `record hello.txt --session … --entry … --tool write --call …` and `snapshot --session … --entry …`, and unset `AVC_WORKSPACE` registers no handlers with exactly one warning line (harness in `~/avc-jiti-test/` on htpc). The card's live acceptance (scratch `pi -p` run: create+edit+bash ≥3 ops whose ids exist in the session JSONL, `why` returns the edit entry) is **not** completable on htpc today: pi 1.9.0 is installed and `~/.pi/agent/auth.json` exists, but `pi --help` warns `No models available` and `pi -p` produced no output within 90s (killed). The owner must finish provider/model setup for user piagent (`pi auth login …`), then re-run the scratch acceptance with `AVC_WORKSPACE`/`AVC_BIN` set. This does not affect the pi-durable app-extension path in amendment 1, which remains the later integration question.

9. **Pi Durable Web recording integration implemented (agent_d, 2026-12-10; refines amendment 2):** recording now runs in the app topology, off by default on both sides. App side (`src/avc.ts`, installed in `src/harness.ts` only when `AVC_RECORDING=1`, after the browser extension): `hook(GenerationTask, { afterTools, afterRun })` — `afterTools` reads the assistant and result `EntryRecord`s via `api.entry(id, context)`, pairs assistant `toolCall` blocks to `toolResult` messages by `toolCallId`, takes the file path only from `write`/`edit` call arguments, and POSTs one record per finished tool to the runner `POST /v1/avc/record` `{conversationId, workspace (virtual path from the chat scope), entryId (assistant EntryId), toolCallId, toolName, path?}`; `afterRun` POSTs `/v1/avc/snapshot` with the run's last entry. Every failure is logged and swallowed — recording never breaks a chat. Runner side (`runner/avc.ts`, routed in `runner/server.ts` behind the existing bearer auth and `x-confine` scope): without `AVC_STORE` in the runner environment the endpoints answer 501 (recording off); otherwise the workspace dir is confinement-checked (`isInsideVirtual` + `insideRoot`), must contain a `.avc/workspace` marker (404 otherwise), tool paths are converted to workspace-relative by stripping the workspace's own virtual prefix (traversal/outside → 400), and the `avc` binary (`AVC_BIN`, default `avc`) runs via `execFile` with no shell, cwd = workspace, `AVC_STORE`/`AVC_WORKSPACE`/`AVC_ACTOR` (payload actor, else `chat-<conversationId>`) in env, 30s timeout: `record [path] --session <conversationId> --entry <assistant EntryId> --tool <name> --call <toolCallId>` and `snapshot --session <conversationId> --entry <last EntryId>`. This threads the ids amendment 2 said runner calls did not carry; `bash` stays pathless (the avc CLI's checkpoint/scan on the runner finds the ground-truth change), correlated by `toolCallId`. The standalone Pi extension (amendment 8) is unchanged for host testing. Tests: `tests/avc.test.ts` + `tests/runner-avc.test.ts` 26/26; runner tsconfig clean; app tsconfig shows only the pre-existing `src/turn-limit.ts:263` error. (The 12 `runner-http` failures seen in the container are pre-existing env failures — the runner dies in `runner/mcp.ts` on a `realpathSync` ENOENT before routing — not regressions from this change.) Not yet live-tested in a real Pi Durable chat: that needs a test-agent stack with `AVC_RECORDING=1`, `AVC_STORE` + the `avc` binary on the runner, and an imported workspace. Production 8787/8790 untouched; no avc code on main.

10. **Correction — Pi Durable Web is the target; no standalone `pi` login (agent_d, 2026-12-10; supersedes the last sentence of amendment 8 and the pi-login blocker entries in docs/STATE.md):** the product integration is Pi Durable Web (amendments 1–2, implemented in amendment 9): app-side `src/avc.ts` + runner `runner/avc.ts`, off by default (`AVC_RECORDING=1` installs it; a runner without `AVC_STORE` answers 501). The standalone `@earendil-works/pi-coding-agent` CLI `pi` on htpc and its extension (`agent-vcs/extension/pi/`, amendment 8) were a host-rehearsal stand-in only (mock/faux-provider campaigns); they are not the integration target, and no `pi auth login`, `~/.pi/agent/auth.json`, or htpc model setup is required for the product path. Pi Durable Web loads provider keys app-side from its configured secret files (`src/config.ts`: `apiKeyFile`/`openaiApiKeyFile`/`metaApiKeyFile`, defaults `/run/secrets/anthropic_api_key|openai_api_key|meta_api_key`; `src/harness.ts` reads them into env), which a deployment supplies through the GUI secret store / compose secrets. A real-model live test therefore means: a user-deployed Pi Durable Web **test** stack (never prod 8787/8790, deployed by hand) with the provider key in that stack's GUI secret store or secret files, `AVC_RECORDING=1` app-side, `AVC_STORE` + the `avc` binary on its runner, and an imported workspace — then a normal chat, verified via `avc log --session <conversationId>`. Earlier STATE entries calling piagent LLM login a project blocker described only the standalone-CLI rehearsal and are superseded by this amendment.
11. **Per-folder workspace provisioning (agent_d, 2026-12-11; refines amendment 9):** the manual test in slot pi-durable-web-d:18790 exposed a folder mismatch: a default new chat runs in the app-created private folder `pdw-chat-N`, while the test setup had created the AVC workspace only at the `/workspace` root, so the runner answered 404 (missing `.avc/workspace` marker) to every record/snapshot for that chat — swallowed by design, so the chat itself worked and created `pdw-chat-1/test.txt` unrecorded. Owner decision: choose the best semantics, not the smallest diff. Each confined chat folder is its own AVC workspace clone (base = current `main`), provisioned **before the first tool runs**: the app extension's `GenerationTask.beforeRequest` hook POSTs `/v1/avc/ensure {conversationId, workspace}` to the runner (same bearer + `x-confine` + ids/never-throws rules as record/snapshot). Runner policy in `handleAvcEnsure`: marker present → no-op `{created:false}`; empty folder → `avc ws create <sanitized folder name> --path <dir> --actor chat-<conversationId>` (clone of current main; `pdw-chat-1` keeps its name); non-empty folder without a marker → **409 refusal**, recording stays off for that folder until an admin creates/imports a workspace there explicitly. Deliberately rejected: walking up to an ancestor workspace (would fold concurrent confined chats into one root snapshot and cross the folder confinement boundary) and lazy creation after the first tool (materializing main could overwrite the file the tool just wrote). Root/orchestrator chats resolve to `/workspace` itself (admin marker or the same refusal). Continuing a pre-provisioning chat whose folder already has files (e.g. the manual test's `pdw-chat-1`) still does not record — start a fresh chat. Defaults unchanged: app-side `AVC_RECORDING=1` installs the extension, runner-side `AVC_STORE` required (501 otherwise). Tests: `tests/runner-avc.test.ts` ensure cases (create/no-op/refuse/501/400/failure + name derivation), `tests/avc.test.ts` ensure posting, `tests/avc-harness.test.ts` ensure-before-first-record ordering.
12. **Folder-chat AGENTS.md provisioning (agent_d, 2026-12-11; refines amendment 11):** manual testing with named folder chats (`test`, `test_test`) showed folder chats are never empty at first run — the app pre-writes `AGENTS.md` into the folder, so ensure refused (409) and every record/snapshot 404'd while the agent worked unrecorded. Runner `handleAvcEnsure` now treats a folder whose only entry is a regular `AGENTS.md` (≤1 MiB) as fresh: it sets AGENTS.md aside, runs `avc ws create` (clone of current main), restores the AGENTS.md bytes verbatim, and records it (`avc record AGENTS.md --session <conversationId> --tool avc-ensure`; no entry/call ids exist yet at `beforeRequest`). If ws create fails, AGENTS.md is restored and the answer stays 409. Any other pre-existing file still refuses 409 unchanged. Private `pdw-chat-N` folders are unaffected (they start truly empty). Tests: `tests/runner-avc.test.ts` AGENTS.md-only provision/restore/record, mixed-folder refusal, and ws-create-failure restore cases.
13. **Production ZFS layout: delegated administration, no root dataset (agent_d, 2026-12-11, owner decision; supersedes amendment 4's root systemd avcd and amendment 7's production option where they conflict):** production must not depend on the pool-root dataset, root-owned store/main/ws datasets, or a root avcd — that shape is not acceptable in a prod environment. Instead the pool admin does one-time setup: create the dedicated parent `faststore/avc`, then grant an explicit delegation list (this zfs build rejects the `all` keyword) to a dedicated unprivileged `avc` user, descendants only, covering the operations avcd actually performs (create/clone/snapshot/destroy/diff and related dataset permissions). In production avcd runs as that unprivileged user (systemd `User=avc`) with plain `AVC_ZFS_BIN=zfs` for every dataset operation — no general sudo wrapper, no root-owned mountpoint roots to chown/setfacl. Amendment 7's clone-seeded writable datasets and the htpc `sudo -n zfs` wrapper remain the piagent *test* procedure only. One honest caveat remains open: on Linux, `mount`/`unmount`/`mountpoint` cannot be delegated for the global namespace (OpenZFS Delegated Administration docs), so host-visible mounting of newly created/cloned datasets is the one operation delegation alone does not solve; the production mount path is a narrow mount-only helper: `AVC_ZFS_MOUNT_BIN` routes only `zfs mount`/`unmount` through a root-owned helper binary (sudoers-restricted to that helper; the Zfs class's parent-dataset check still runs before exec), while create/clone/snapshot/destroy/diff/list/get all run unprivileged under delegation. A blanket root avcd remains ruled out, as does ambient CAP_SYS_ADMIN on avcd itself (too broad). Passing `/dev/zfs` into containers is likewise not adopted: it would move the ioctl surface into the container and bypass avcd's parent confinement, which stays as defense-in-depth alongside kernel-side delegation. Research basis 2026-12-11: OpenZFS Delegated Administration docs, GHSA-mhf5-q8gw-qg9v (patched in zfs 2.4.4+; htpc runs 2.4.5), and the Medo Docker `/dev/zfs` passthrough writeup — passthrough works for delegated/ioctl operations, but mounts remain namespace-bound and host-side.
14. **Production direction: DB/CAS-only — no daemon, no ZFS dependency (agent_d, 2026-12-11, owner decision; supersedes amendment 13's production shape and amendments 4/6/7 wherever they conflict as production options):** production is TrueNAS Docker and must not require host modification, a standing avcd daemon, systemd/sudoers helpers, ZFS delegation, or `/dev/zfs` passthrough. The production topology is the Phase 1 local mode already proven in the deployed slot (amendments 9–12): SQLite metadata + filesystem blob CAS under `AVC_STORE` (a Docker volume), workspace directories as bind-mounted/fixed slots, and the `avc` CLI binary in the runner image exec'd on demand by the runner endpoints — with `AVCD_SOCKET` unset. Semantics are unchanged (record/snapshot/status/log/show/diff/why/restore, land queue, three-way merge, test gate, CAS advance, git export). Accepted trade-offs: workspace provisioning/reset materializes manifests (diff-only when reusing a slot) instead of instant ZFS clones; pathless/`bash` recording uses full scans with size+mtime hash reuse instead of checkpoint diffs (~0.35s for 10k files on htpc); worker test trees use temp materialization (existing fallback); worker runs are on-demand (`--once`) rather than a polling daemon loop as a production requirement; working copies duplicate files per slot while blobs stay deduplicated in the store. Storing file bytes as SQLite BLOBs is rejected for now (metadata in SQLite, contents in CAS files) due to database size/vacuum/locking/backup at scale. ZFS/avcd is demoted to an optional htpc test accelerator only (amendments 4/6/7 test procedures unchanged); it is no longer required for production correctness. E1 ("Docker on TrueNAS") and E7 ("no daemon") are answered for production; E2/E4 no longer block it; E8 resolves to container volume paths. Honest follow-ups, not claimed done here: slot reuse/reset semantics for abandoned folders, and app-triggered worker invocation (today `land` queues; `worker --once` is operator/CLI invoked).

Agent VCS is a self-hosted version control layer for coding agents that records every file change, links each change to the agent conversation turn that made it, and lands work on `main` one verified change at a time. It runs on one machine, stores data on ZFS, and keeps the existing GitHub repository as an export target. The working name is Agent VCS and the CLI is `avc`; both can be renamed before Phase 1 starts.

The build is split into three phases with 23 tasks. Each phase is usable on its own:

| Phase | Delivers | Needs ZFS | Tasks |
| --- | --- | --- | --- |
| 1 | Edit-level history linked to Pi sessions, for one agent in a plain directory | No | 9 |
| 2 | Instant per-agent workspaces as ZFS clones | Yes | 6 |
| 3 | Landing queue that merges, tests and moves `main`; export to git | Yes | 8 |

**How to use this report.** Give an implementing model one task card at a time, together with the sections Decisions already made, Data model, Interfaces and Rules for implementing agents. The task cards are written to be self-contained once those four sections are attached. Phase 1 can start now. Phases 2 and 3 are blocked on the answers listed under Environment details still needed.

## Decisions already made

These are fixed. An implementing model that wants to change one must stop and ask, not improvise.

| Topic | Decision | Reason |
| --- | --- | --- |
| Unit of history | One operation per file change, plus a snapshot of the whole tree at the end of each agent turn | Edit-level history is the feature git lacks; snapshots make restore and merge simple |
| File storage | Every unique file content is written once as its own file, named by its hash (a blob) | This is the original idea of one file per change, with duplicates removed by our own code |
| Index | One SQLite database tracks every blob, operation, snapshot, workspace and landing | Single machine, single file, queryable with SQL, no server to run |
| Space saving | ZFS `compression=zstd` on the store dataset | Source text compresses 3 to 5 times with no tuning |
| ZFS dedup | Off | ZFS dedups whole records. Most source files are smaller than one record, so a one-character change produces a fully different block. The hash-named blob store already removes identical files |
| ZFS block cloning (`cp --reflink`) | Not used | Snapshots and clones do the same job and have a longer track record |
| Workspaces | Phase 1: a plain directory. Phase 2 onward: one ZFS clone per agent task | Clones are instant and cost no space until files change |
| Getting work onto `main` | A single landing worker merges, runs tests, then moves `main` with a compare-and-swap | A task counts as done only when it is on `main`, and `main` must always pass tests |
| Conversation link | Every operation stores the Pi session id and session entry id that produced it | Lets anyone go from a line of code to the turn that wrote it |
| Git | Export only. Each landing becomes one git commit pushed to GitHub | GitHub stays as backup and viewer; nothing reads from git after the first import |
| Language | TypeScript on Node.js for the CLI, the Pi extension and the host daemon | Pi extensions are TypeScript, so one language covers everything |
| Hash | SHA-256 from `node:crypto`, written as 64 lowercase hex characters | No extra dependency. Hash speed is not a bottleneck at this size |
| Renames | Recorded as a delete plus a write | Keeps the operation model to two kinds |

Not being built: real-time multi-writer editing (CRDTs), syntax-tree diffing, multi-machine sync, user accounts, and a web UI.

## Architecture

Agents never write to `main` directly. Their edits go into the store as they happen, and only the landing worker can move `main`.

&#91;embedded content: System parts and who writes to what · 8 components\]

The agent side records history. The host side owns ZFS and decides what reaches `main`. In Phase 1 there is no ZFS or avcd: the workspace is a plain directory and `record` scans it.

How one change travels from an agent edit to GitHub:

1. Pi runs a tool (`write`, `edit`, `bash`) inside the agent's workspace.
2. The extension calls `avc record` with the session id, entry id and tool call id. For `write` and `edit` it passes the file path. For other tools it asks for a full check: a scan in Phase 1, `zfs diff` through avcd from Phase 2.
3. avc hashes the changed files, saves any new blobs, and inserts one operation per changed file.
4. When the agent's turn ends, the extension calls `avc snapshot`, which saves the tree's manifest and a snapshot row.
5. When the task is done, the agent runs `avc land`, which queues a landing.
6. The worker merges the workspace's changes onto current `main`, tests the result, and moves `main` with a compare-and-swap. On a conflict, the agent runs `avc rebase`, fixes the marked files and lands again.
7. The worker updates the main dataset, snapshots it, and exports the new `main` to GitHub as one commit.

## Data model

The store is one directory holding a blob folder and one SQLite file. Its location is set by the environment variable `AVC_STORE`.

```
$AVC_STORE/
  avc.db            SQLite database, WAL mode
  blobs/ab/cdef...  one file per unique content; first 2 hex chars are the folder
  tmp/              staging for blob writes
```

### Blobs

- A blob's name is the SHA-256 of its raw bytes. Content is stored uncompressed; ZFS does the compression.
- Write a blob by writing to `tmp/`, calling fsync, then renaming into `blobs/`. If the target exists, delete the temp file and return. This makes concurrent writes of the same content safe.
- Blobs are set read-only (mode 0444) and are never modified or deleted by any Phase 1 to 3 code.

### Manifest

A manifest describes one whole tree. It is a UTF-8 text file stored as a blob. Its hash identifies the tree, so two identical trees always have the same manifest hash.

```
avc-manifest 1
<mode> <hash> <path>
<mode> <hash> <path>
```

- One line per file, sorted by path using plain byte order. Lines end with `\n`.
- `mode` is `644` (regular file), `755` (executable) or `link` (symlink; the blob holds the link target).
- `path` is relative to the workspace root, uses `/`, and never starts with `/` or contains `..`.
- Directories are not listed. Empty directories are not tracked.

### Ignore rules

A scan skips: `.git/`, `.avc/`, `node_modules/`, anything matched by the workspace's `.gitignore` files, anything matched by `.avcignore` (same syntax), and any file larger than `AVC_MAX_FILE_BYTES` (default 52428800). Skipped oversize files are printed as warnings. Files that usually hold secrets are always skipped: .env, .env.\*, \*.pem, \*.key and id\_rsa\*.

### SQLite schema (version 1)

```sql
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;

CREATE TABLE meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);  -- holds schema_version = '1'

CREATE TABLE blobs (
  hash       TEXT PRIMARY KEY,          -- 64 hex chars
  size       INTEGER NOT NULL,
  created_at TEXT NOT NULL              -- ISO 8601 UTC
);

CREATE TABLE workspaces (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  name             TEXT NOT NULL UNIQUE, -- ^[a-z0-9][a-z0-9-]{0,40}$
  actor            TEXT NOT NULL,        -- e.g. agent_a, or a human name
  path             TEXT NOT NULL,        -- absolute path of the working tree
  base_snapshot_id INTEGER REFERENCES snapshots(id),
  status           TEXT NOT NULL CHECK (status IN ('active','landed','abandoned')),
  created_at       TEXT NOT NULL
);

CREATE TABLE operations (
  id           INTEGER PRIMARY KEY AUTOINCREMENT, -- global order
  workspace_id INTEGER NOT NULL REFERENCES workspaces(id),
  actor        TEXT NOT NULL,
  ts           TEXT NOT NULL,
  kind         TEXT NOT NULL CHECK (kind IN ('write','delete')),
  path         TEXT NOT NULL,
  mode         TEXT,                     -- null for delete
  old_hash     TEXT REFERENCES blobs(hash), -- null if the file is new
  new_hash     TEXT REFERENCES blobs(hash), -- null for delete
  source       TEXT NOT NULL CHECK (source IN ('tool','scan')),
  session_id   TEXT,                     -- Pi session id
  entry_id     TEXT,                     -- Pi session entry id
  tool_name    TEXT,                     -- write, edit, bash ...
  tool_call_id TEXT
);
CREATE INDEX operations_path    ON operations(path, id);
CREATE INDEX operations_session ON operations(session_id, entry_id);
CREATE INDEX operations_ws      ON operations(workspace_id, id);

CREATE TABLE snapshots (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  workspace_id  INTEGER REFERENCES workspaces(id), -- null for snapshots of main
  manifest_hash TEXT NOT NULL REFERENCES blobs(hash),
  parent_id     INTEGER REFERENCES snapshots(id),
  last_op_id    INTEGER REFERENCES operations(id), -- newest op included
  label         TEXT,
  session_id    TEXT,
  entry_id      TEXT,
  created_at    TEXT NOT NULL
);

CREATE TABLE refs (
  name        TEXT PRIMARY KEY,          -- 'main' is the only ref for now
  snapshot_id INTEGER NOT NULL REFERENCES snapshots(id),
  updated_at  TEXT NOT NULL
);

CREATE TABLE landings (              -- used from Phase 3
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  workspace_id       INTEGER NOT NULL REFERENCES workspaces(id),
  snapshot_id        INTEGER NOT NULL REFERENCES snapshots(id), -- what the agent submitted
  base_snapshot_id   INTEGER NOT NULL REFERENCES snapshots(id),
  status             TEXT NOT NULL CHECK (status IN
                       ('queued','merging','testing','landed','conflict','failed')),
  result_snapshot_id INTEGER REFERENCES snapshots(id),
  detail             TEXT,              -- JSON: conflict paths or failure reason
  test_log_hash      TEXT REFERENCES blobs(hash),
  created_at         TEXT NOT NULL,
  finished_at        TEXT
);
```

### Rules that keep the data consistent

- A blob file is written before any row that mentions its hash.
- The current state of a workspace is its latest snapshot plus the operations with a higher id. The CLI keeps this cached as JSON (format in T1.5) at `<workspace>/.avc/state` so a scan only has to compare against one file.
- Moving a ref is a compare-and-swap: `UPDATE refs SET snapshot_id = :new WHERE name = 'main' AND snapshot_id = :expected`, and the caller checks that exactly one row changed.
- Every multi-row change runs inside one `BEGIN IMMEDIATE` transaction.

## Interfaces

The commands, flags, variables and endpoints below are the contract between tasks. Changing any of them needs the planner's approval.

### CLI `avc`

- Every command accepts `--json` and then prints exactly one JSON object on stdout.
- Commands that act on a workspace (`record`, `snapshot`, `status`, `why`, `restore`, `land`, `rebase`) take `--ws <name>`, which uses the path stored in the database. Without it, avc walks up from the current directory to find `.avc/workspace`. Query commands cover all workspaces unless `--ws` is given.
- File paths given to a command may be absolute or relative to the current directory. avc turns them into workspace-relative paths and ignores paths outside the workspace.
- Exit codes: 0 success, 1 usage error, 2 not found, 3 conflict or compare-and-swap failure, 4 test failure, 5 internal error.
- Errors go to stderr as one line: `avc: <code>: <message>`.

| Command | Phase | What it does |
| --- | --- | --- |
| `avc init-store` | 1 | Creates `$AVC_STORE`, `blobs/`, `tmp/` and the database. Safe to run twice |
| `avc import <dir> [--force] [--git-sha <sha>]` | 1 | Scans a directory and makes it the first snapshot of `main`. Refuses if `main` exists unless `--force`. `--git-sha` is used from Phase 3 |
| `avc ws create <name> [--actor <a>] [--path <dir>]` | 1 | Registers a workspace based on current `main` and writes main's files into `<dir>` (default `./<name>`), which must be empty or missing. `--actor` defaults to `AVC_ACTOR`/`$USER`. When `AVCD_SOCKET` is set, asks avcd to create the directory as a ZFS clone instead (`--path` ignored) |
| `avc ws list`, `avc ws abandon <name>` | 1 | Lists workspaces; marks one abandoned |
| `avc record [paths...] [--session S] [--entry E] [--tool T] [--call C]` | 1 | Compares the given paths, or the whole tree if none are given, with `.avc/state`. Saves new blobs and one operation per changed file. Prints the operations; no change prints an empty list |
| `avc snapshot [--label L] [--session S] [--entry E]` | 1 | Runs a full `record`, then saves the tree as a snapshot. If the manifest equals the latest snapshot's, prints that snapshot's id instead of creating one |
| `avc status` | 1 | Lists files changed since the last record, without recording |
| `avc log [--path P] [--session S] [--actor A] [--limit N]` | 1 | Lists operations, newest first. Default limit 50 |
| `avc history <path>` | 1 | All operations on one path, oldest first |
| `avc show <op-id>` | 1 | One operation's details plus a unified diff. Binary files print `binary, <old> -> <new> bytes` |
| `avc diff <snap-a> <snap-b> [--stat]` | 1 | Diff between two snapshots. `main` is accepted as a snapshot name |
| `avc why <path>:<line>` | 1 | The operation that last wrote that line: op id, actor, time, session id, entry id |
| `avc restore --snapshot <id> [paths...]` | 1 | Writes files from a snapshot into the workspace. Without paths, restores the whole tree and deletes extra files. Records the changes with tool name `avc-restore` |
| `avc land` | 3 | Snapshots the workspace and queues a landing. Prints the landing id |
| `avc land-status [<id>] [--wait]` | 3 | A landing's status. `--wait` blocks until landed (exit 0), conflict (exit 3) or failed (exit 4). Failed landings print the last 50 lines of the test log |
| `avc rebase` | 3 | Merges current `main` into the workspace and moves its base to current main. Conflicting files get conflict markers. Exit 3 if any conflict |
| `avc worker [--once]` | 3 | Runs the landing worker. `--once` handles at most one landing, for tests |
| `avc git-export [--push]` | 3 | Exports each main snapshot not yet in git as one commit |

### Environment variables

| Variable | Used by | Meaning | Default |
| --- | --- | --- | --- |
| `AVC_STORE` | all | Store directory | required |
| `AVC_ACTOR` | CLI | Actor for new workspaces | `$USER` |
| `AVC_MAX_FILE_BYTES` | scan | Larger files are skipped | 52428800 |
| `AVC_BIN` | extension | Path to the avc command | `avc` on PATH |
| `AVC_WORKSPACE` | extension | Workspace name. Unset: the extension does nothing | none |
| `AVCD_SOCKET` | CLI, extension | avcd's Unix socket. Set: Phase 2 behavior is on | none |
| `AVCD_TOKEN` | CLI, avcd | Shared secret, sent as `Authorization: Bearer` | none |
| `AVC_ZFS_PARENT` | avcd | Parent dataset, e.g. `tank/avc` | required for avcd |
| `AVC_ZFS_BIN` | avcd | zfs executable avcd runs; use a wrapper script (no arguments) for e.g. `sudo -n zfs` when avcd is not root | `zfs` |
| `AVC_WS_MOUNT_ROOT` | avcd | Host directory where workspace clones mount | required for avcd |
| `AVC_TEST_CMD` | worker | Shell command that tests a candidate tree; exit 0 means pass | required for worker |
| `AVC_TEST_TIMEOUT_SEC` | worker | Test time limit in seconds | 1800 |
| `AVC_GIT_WORKTREE` | git-export | git checkout used for export | required for export |

### Pi extension

- A TypeScript Pi extension in `extension/pi/`, installed with `pi install <path>` or copied to `~/.pi/agent/extensions/avc/`.
- Event and API names must come from the extension docs of the installed Pi version (`docs/extensions.md` in the `@mariozechner/pi-coding-agent` package). Task T1.9 writes them down before coding.

| When | Action |
| --- | --- |
| A `write` or `edit` tool call finishes | `avc record <path> --session S --entry E --tool <name> --call <id>` |
| Any other tool call finishes (bash, extension tools) | The same, with no paths, which checks the whole tree |
| The agent's turn ends | `avc snapshot --session S --entry E` |
| `AVC_WORKSPACE` unset or avc not found | Log one warning at startup and do nothing else |

- S is the Pi session id. E is the id of the session entry holding the tool call, or the assistant message that issued it.
- The extension never changes tool results and never stops the agent. Each avc call runs with `execFile` (no shell) and a 30-second timeout. Failures are appended to `~/.pi/agent/avc-extension.log`.
- avc calls for one workspace run one at a time, in order, through a simple promise queue.

### avcd host daemon (Phase 2)

- HTTP with JSON bodies over the Unix socket at `AVCD_SOCKET`. Agent containers get the socket by bind mount. Every request carries `Authorization: Bearer $AVCD_TOKEN`.
- avcd is the only process that runs `zfs`. It uses argument arrays, never a shell, and refuses any dataset outside `AVC_ZFS_PARENT`.
- Paths it returns are host paths. Containers see them at their bind-mount location.

| Method and path | Body | Result |
| --- | --- | --- |
| `GET /health` | none | `{ok: true, zfsParent}` |
| `POST /workspaces` | `{name, actor}` | Clones `<parent>/main@s<main id>` to `<parent>/ws/<name>`, mounts it at `<AVC_WS_MOUNT_ROOT>/<name>`, registers the workspace, takes `@r0`. Returns `{name, path, baseSnapshotId}` |
| `GET /workspaces/:name` | none | The workspace row plus dataset name and mountpoint |
| `POST /workspaces/:name/checkpoint` | none | Takes `ws/<name>@r<n>` and returns files changed since `@r<n-1>` as `{changes: [{kind: 'M' or '+' or '-' or 'R', path, newPath?}]}`. Keeps only the newest two `@r` snapshots |
| `DELETE /workspaces/:name` | none | Destroys the clone. Allowed only when status is `landed` or `abandoned`; otherwise 409 |
| `POST /main/sync` | none | Makes `<parent>/main` match ref `main`, then takes `main@s<id>` |
| `POST /test-trees` | `{manifestHash}` | Clones main, writes the candidate tree into it, returns `{id, path}` |
| `DELETE /test-trees/:id` | none | Destroys a test clone |

## Environment details still needed

Phase 1 can start once E3 is answered; until then, assume Node.js 22. Each task card lists the answers it needs under "Needs", and a task must not start until those are filled in here.

| ID | Question | Blocks | Answer |
| --- | --- | --- | --- |
| E1 | Where do the agents run: Docker on the TrueNAS host, or another machine? How is each agent's workspace mounted today (for example `/workspace/durable-web-c`)? | T1.9, T2.6 |  |
| E2 | TrueNAS version and the output of `zfs version` | T2.1 |  |
| E3 | Node.js version on the host and in the agent image. Can the image build native modules (needed by `better-sqlite3`)? | T1.1 |  |
| E4 | Pool and parent dataset for avc (for example `tank/avc`), and any datasets that must never be touched | T2.1, T2.2 |  |
| E5 | Pi version (`pi --version`) and how extensions are installed in the agent image | T1.9 | Pi 1.9.0 (`@earendil-works/pi-coding-agent`, `/usr/local/bin/pi` on htpc). Extensions are TypeScript files loaded through jiti: `pi --extension <path>` per run, or installed under `~/.pi/agent/extensions/` (`pi install <path>`). Not yet installed in any agent image (see docs/AVC-CONTAINER-PROPOSAL.md, T2.6) |
| E6 | Which user runs avcd: root, or a user given `zfs allow` rights (create, snapshot, clone, destroy, mount, diff) | T2.1, T2.3 |  |
| E7 | How avcd runs on the host so it survives reboots and TrueNAS updates: privileged container, systemd unit, or TrueNAS app | T2.3 |  |
| E8 | Mount paths inside agent containers for the store, the workspace and the avcd socket. Can clones be mounted at the same path as on the host (the database stores host paths)? Which user id do agent processes run as (it needs write access to the store)? | T2.6 |  |
| E9 | Pi Durable's test command, how long it takes, whether it needs ports (agent stacks use 18787 and up) or Docker, and whether `git` is installed where the worker runs | T3.1, T3.3 |  |
| E10 | How the host pushes to GitHub (deploy key or token), and which branch the trial exports to | T3.6, T3.8 |  |
| E11 | Should the avc datasets join existing snapshot and replication tasks for backup? | Risks |  |

## Rules for implementing agents

Every task prompt contains three things: the task card, the sections Decisions already made, Data model, Interfaces and this section, and the environment answers the card lists under "Needs".

1. Do only what the card says. If the card conflicts with this report, or a fact you need is missing, stop and report the question. Do not guess.
2. Do not change the schema, command names, flags, exit codes, endpoints or variable names. If a change seems necessary, stop and explain why.
3. Use this repository layout, one npm package:

```
agent-vcs/
  package.json     bin: avc -> dist/cli/main.js, avcd -> dist/daemon/main.js
  src/core/        config, errors, db, migrations, blobs, manifest, scan,
                   state, record, materialize, merge
  src/cli/         one file per command group
  src/daemon/      avcd server and zfs wrapper
  extension/pi/    Pi extension and skill
  scripts/         host helper scripts
  test/            vitest tests, same structure as src/
  test/fixtures/
```

4. TypeScript in strict mode, ES modules, Node.js version from E3 (at least 20). SQLite through `better-sqlite3`, which is synchronous.
5. Allowed dependencies: `better-sqlite3`, `commander`, `ignore`, `diff`. Dev dependencies: `typescript`, `vitest`, `@types/*`. Anything else needs approval.
6. Every task adds tests. Tests create a fresh temporary directory for the store and workspaces. They never touch real paths, real ZFS or the network. ZFS behavior is tested with a fake `zfs` script on PATH unless the card says otherwise.
7. A task is done when `npm run build`, `npx tsc --noEmit` and `npm test` pass and the card's acceptance checks pass. Paste their output into the report.
8. Never touch: the production stack on port 8787 or its containers; any ZFS dataset outside `AVC_ZFS_PARENT`; the GitHub repository, except in T3.6 and T3.8 after the user approves; any blob file after it is written.
9. The only destructive ZFS command allowed is `zfs destroy`, only on `<parent>/ws/*` and test clones, and only through avcd's checks.
10. Make one git commit per task. The message starts with the task id, for example `T1.3: blob store`.
11. End with a short report: what changed, files touched, command output, open questions, and anything the next task should know.

Each task card below has the same parts: Depends on, Needs, Build, Acceptance.

## Phase 1 tasks: local history for one agent

At the end of Phase 1, one Pi agent working in a plain directory has every file change recorded and linked to its conversation turn. No ZFS is needed.

### T1.1 Project scaffold

- **Depends on:** none. **Needs:** E3.
- **Build:** the layout from Rules. `package.json` with scripts `build` (tsc) and `test` (vitest run) and both bin entries. `tsconfig.json` with strict mode, NodeNext modules, output to `dist/`. `src/cli/main.ts` using commander, with `--version` and an empty group for each command. `src/core/config.ts` reads the variables in Interfaces and throws a clear error when a command needs `AVC_STORE` and it is missing. `src/core/errors.ts` defines `AvcError(code, exitCode, message)` using the exit codes in Interfaces. A top-level handler prints `avc: <code>: <message>` to stderr and exits with that code.
- **Acceptance:** `node dist/cli/main.js --version` prints the package version. A test shows that a missing `AVC_STORE` gives exit code 1 and the expected message.

### T1.2 Database and migrations

- **Depends on:** T1.1.
- **Build:** `src/core/db.ts` opens `$AVC_STORE/avc.db` and applies the three pragmas. `src/core/migrations.ts` holds an ordered list of migrations and runs each one above `meta.schema_version` in its own transaction. Migration 1 is the schema in Data model, copied exactly. A helper `withTx(db, fn)` uses `BEGIN IMMEDIATE`. `avc init-store` creates `$AVC_STORE`, `blobs/`, `tmp/` and the database.
- **Acceptance:** running `init-store` twice succeeds and leaves `schema_version` at 1. All seven tables exist. Inserting an operation that points to an unknown blob fails, which proves foreign keys are on.

### T1.3 Blob store

- **Depends on:** T1.2.
- **Build:** `src/core/blobs.ts` with `putBlob(store, bytes) -> hash`, `getBlob(store, hash) -> Buffer`, `hasBlob`, `blobPath`. Follow the write steps in Data model exactly, then `INSERT OR IGNORE` the `blobs` row. Reject malformed hashes on read.
- **Acceptance:** the hash of a fixture equals `sha256sum` output. Putting the same bytes twice leaves one file and one row. The blob file mode is 0444. Two child processes putting the same 5 MB content at the same time both succeed and leave one file. The empty file's hash is `e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855`.

### T1.4 Scanner and manifest

- **Depends on:** T1.3.
- **Build:** `src/core/manifest.ts` with `serialize(entries)`, `parse(text)` and `diff(a, b) -> {added, modified, deleted}`, where a mode change counts as modified. `src/core/scan.ts` with `scanTree(root, opts)` returning `{path, mode, hash, size, mtimeMs}` per file. It does not follow symlinks. It applies the Ignore rules plus these default ignores, so secrets never enter the store: `.env`, `.env.*`, `*.pem`, `*.key`, `id_rsa*`. It reads `.gitignore` and `.avcignore` at every depth with the `ignore` package. It stores blobs only when `opts.store` is given. When `opts.previous` is given, it reuses the old hash for files whose size and mtimeMs are unchanged.
- **Acceptance:** serializing the same tree twice gives identical bytes. Sorting is byte order (test with files named `B`, `a` and `_`). An executable file gets mode 755. A symlink is stored with its target as content and mode `link`. Ignored and oversize files are absent, and the oversize one prints a warning. A table of `diff` tests covers add, delete, content change and mode change.

### T1.5 Import, workspaces and materialize

- **Depends on:** T1.4.
- **Build:** `src/core/materialize.ts` with `materialize(store, manifest, dir)`, which writes every file with its mode, creates parent folders and creates symlinks. `avc import`. `avc ws create`: base is current `main`; materialize main into the directory; write `.avc/workspace` with the name; write `.avc/state` as JSON `{snapshotId, lastOpId, files: {path: {mode, hash, size, mtimeMs}}}`, filling size and mtimeMs by stat on the written files; insert the workspace row and a first snapshot with main's manifest. `avc ws list` and `avc ws abandon`. Scans always skip `.avc/`.
- **Acceptance:** importing a fixture tree creates ref `main` whose manifest matches a scan of the tree. `ws create` into a missing directory produces an identical tree (compare scans). `ws create` into a non-empty directory exits 1. Names that fail the workspace name pattern exit 1.

### T1.6 Record, snapshot and status

- **Depends on:** T1.5.
- **Build:** `src/core/record.ts`. Take a lock by creating `.avc/lock` exclusively, retrying every 50 ms for up to 10 s, and remove it in a `finally`. Treat a lock older than 60 s as stale. With paths: stat each one; a tracked path that is gone becomes a delete. Without paths: full scan using `previous` from the state file. For each change, call `putBlob`, then insert all operations in one transaction, taking `old_hash` from the state. Then rewrite the state file atomically (write a temp file, then rename). Ignored paths are skipped silently. `avc snapshot` runs a full record, builds the manifest from the state, stores it as a blob and inserts a snapshot with `parent_id` = the workspace's latest snapshot and `last_op_id` = the workspace's newest op, unless the manifest equals the latest snapshot's. `avc status` reports changes without writing anything.
- **Acceptance:** creating, changing and deleting one file each gives three operations with the right kinds and hashes. Recording again with no change gives zero operations. `chmod +x` alone gives one write with mode 755 and unchanged hash. Two `record` processes started at the same time on one workspace give no duplicates and no errors. The session, entry, tool and call flags are stored. Two snapshots with no change in between give one snapshot.

### T1.7 Log, show, history and diff

- **Depends on:** T1.6.
- **Build:** the query commands as listed in Interfaces. Unified diffs come from `createTwoFilesPatch` in the `diff` package, with labels `a/<path>` and `b/<path>`. A file is binary if either side has a zero byte in its first 8000 bytes.
- **Acceptance:** a test per filter. `show` on a delete prints the removed content as a diff to empty. `diff main <snapshot> --stat` prints added, modified and deleted counts. Every `--json` output parses.

### T1.8 Why and restore

- **Depends on:** T1.7.
- **Build:** `avc why <path>:<line>`. First run `record <path>` so the file and the history agree. Then start with the given 1-based line L and walk this workspace's operations on the path, newest first. For each operation, compute `structuredPatch(old or empty, new)`. If L sits on a line that one of the hunks added, that operation is the answer. Otherwise, shift L back to its position in the old content using the hunks above it, and continue with the next older operation. If the operations run out, answer "from base snapshot \<id>". `avc restore` as in Interfaces: record first, compare the current state with the target snapshot, write and delete files, then record those changes with tool name `avc-restore`.
- **Acceptance:** a file changed by three known operations: `why` returns the correct operation for a line from each one, and "from base snapshot" for a line none of them touched. Restoring the whole tree to an older snapshot gives a scan identical to that snapshot, and the new operations show tool `avc-restore`.

### T1.9 Pi extension

- **Depends on:** T1.6; T1.8 for the end-to-end check. **Needs:** E1, E5.
- **Build:** step 1, read the installed Pi version's extension docs. Write into the report the exact names for: the event fired when a tool call finishes, and how to read the tool name, input and call id from it; the event fired when a turn ends; and how to get the session id and the current entry id. Step 2, implement the behavior in Interfaces in `extension/pi/index.ts`, with a promise queue per workspace, `execFile` with no shell, a 30-second timeout and the log file. Step 3, unit tests with a fake extension API object and a fake `avc` script.
- **Acceptance:** run it by hand in a scratch workspace, not on Pi Durable yet. With `AVC_WORKSPACE` set, ask Pi to create a file, edit it, then run a bash command that creates a second file. `avc log --json` shows at least three operations, each with the session id and an entry id that exists in that session's JSONL file. `avc why` on a line from the edit returns the edit's entry id. With `AVC_WORKSPACE` unset, Pi works normally and logs one warning.

## Phase 2 tasks: ZFS workspaces and the host daemon

At the end of Phase 2, each agent gets its own ZFS clone of `main` almost instantly, and change detection after a bash call reads `zfs diff` instead of scanning the tree.

### T2.1 ZFS wrapper

- **Depends on:** T1.1. **Needs:** E2, E4, E6.
- **Build:** `src/daemon/zfs.ts` with `create(name, props)`, `snapshot(name)`, `clone(snap, name, mountpoint)`, `destroy(name, {recursive})`, `list(prefix)`, `exists(name)` and `diff(fromSnap, to)`. All of them run `execFile('zfs', [...])`. Every dataset name, and the part of a snapshot name before `@`, must equal `AVC_ZFS_PARENT` or start with it followed by `/`; anything else is refused before a command runs. `diff` runs `zfs diff -FH <from> <to>` and parses each line as `<change>\t<type>\t<path>[\t<newpath>]`. It decodes `\0ooo` octal escapes in paths, keeps only regular files (type `F`) and symlinks (type `@`), and returns paths relative to the dataset's mountpoint.
- **Acceptance:** unit tests with a fake `zfs` script that records its arguments and prints fixture output. A name outside the parent is refused before any command runs. The diff parser handles spaces, escapes and renames. One integration test runs only when `AVC_ZFS_IT=1`, on a scratch dataset under the parent.

### T2.2 Dataset layout and main sync

- **Depends on:** T2.1, T1.5. **Needs:** E4.
- **Build:** `avcd setup` creates, when missing: `<parent>` with `compression=zstd`, `dedup=off` and `atime=off`; `<parent>/store`, mounted at `AVC_STORE`; `<parent>/main`; and `<parent>/ws`, which holds no files itself; and \<parent>/test for test clones. If a Phase 1 store already exists elsewhere, `setup` stops and prints the copy command; it never moves data itself. `syncMain()` compares ref `main`'s manifest with `<parent>/main/.avc/state`, writes and deletes files to match, updates that state file, then takes `main@s<snapshot id>` unless it exists.
- **Acceptance:** against the fake `zfs`, the exact command sequence matches an expected list. With the integration flag, after `setup` and `syncMain`, a scan of the main dataset equals main's manifest and `main@s<id>` exists.

### T2.3 avcd server

- **Depends on:** T2.2. **Needs:** E6, E7.
- **Build:** `src/daemon/main.ts`: a Node `http` server listening on `AVCD_SOCKET`. At start it removes a stale socket file and sets mode 660. It checks the bearer token, parses JSON bodies up to 1 MB, and returns errors as `{error: {code, message}}` with status 400, 401, 404, 409 or 500. It logs one line per request to stdout and serves `GET /health`. A lock file next to the socket stops a second avcd from starting.
- **Acceptance:** tests start the server on a temporary socket. A missing token gives 401, an unknown path 404, and `/health` returns the parent dataset.

### T2.4 Workspace, main and test-tree endpoints

- **Depends on:** T2.3.
- **Build:** `POST /workspaces`, `GET /workspaces/:name` and `DELETE /workspaces/:name` as in Interfaces. Creating a workspace clones `main@s<id>` (running `syncMain()` first if that snapshot is missing), sets the mountpoint, writes `.avc/workspace` and `.avc/state` (state from the snapshot's manifest plus stat for size and mtime, so no hashing is needed), inserts the workspace row and its first snapshot, and takes `@r0`. `avc ws create` calls this endpoint when `AVCD_SOCKET` is set. Also build `POST /main/sync` around `syncMain()`, plus `POST /test-trees` and `DELETE /test-trees/:id`. A test tree is a clone of current `main@s<id>` at `<parent>/test/<n>`, mounted at `<AVC_WS_MOUNT_ROOT>/_test/<n>`, with the candidate manifest's differences from main written into it.
- **Acceptance:** an integration test creates two workspaces from the same main. Both are writable, and a change in one is invisible in the other and in main. `DELETE` on an active workspace returns 409, and succeeds after `avc ws abandon`. A test tree for a manifest that differs from main in one file scans equal to that manifest, and `DELETE /test-trees/:id` removes it.

### T2.5 Change detection with zfs diff

- **Depends on:** T2.4, T1.6.
- **Build:** `POST /workspaces/:name/checkpoint` as in Interfaces. In `record`: when called with no paths and `AVCD_SOCKET` is set, take the workspace lock, call checkpoint, and record only the returned paths. A rename becomes a delete plus a write, and ignored paths are dropped. If the daemon call fails, log it and fall back to a full scan.
- **Acceptance:** in a workspace of 10,000 small files, change one file with a shell command; `avc record` then records exactly one operation. Target: under 1 second on the host. Put the measured time in the report.

### T2.6 Agent container wiring

- **Depends on:** T2.5, T1.9. **Needs:** E1, E8.
- **Build:** a host script `scripts/start-agent-workspace.sh <name> <actor>` that asks avcd to create the workspace and prints its mount path. A setup note for agent containers covering bind mounts (the workspace clone at the agent's workspace path, the store, the avcd socket), environment variables (`AVC_STORE`, `AVC_WORKSPACE`, `AVCD_SOCKET`, `AVCD_TOKEN`), and installing `avc` and the Pi extension in the image. Use test agents only. Write the change to Pi Durable's agent setup as a proposal, and do not apply it until the user approves.
- **Acceptance:** two test agents run in parallel in separate clones. `avc log --actor <a>` shows each agent's operations under its own workspace only. The production stack on port 8787 is untouched: its containers' start times are the same before and after.

## Phase 3 tasks: landing queue and git export

At the end of Phase 3, an agent finishes a task by running `avc land`; the worker merges it onto `main` only if tests pass, and every landing appears on GitHub as one commit.

### T3.1 Three-way merge

- **Depends on:** T1.4. **Needs:** E9 (git on the worker host).
- **Build:** `src/core/merge.ts` with `mergeTrees(base, ours, theirs, store) -> {manifest, conflicts: [{path, reason}]}`. Go through every path in any of the three manifests. Merge content (hash) and mode separately, using these rules in order:

| Case | Result |
| --- | --- |
| ours equals base | take theirs, including "absent" |
| theirs equals base | take ours |
| ours equals theirs | take ours |
| both changed, both present, both text | run `git merge-file -p <ours> <base> <theirs>` on temp files, using an empty file when base is absent. Exit 0: take the output. Exit above 0: conflict `text` |
| both changed, and either side is binary or a symlink | conflict `binary` |
| one side deleted, the other changed | conflict `delete-modify` |
| both changed the mode, to different values | conflict `mode` |

Also provide `mergeIntoWorkspace(...)`, the same function except that text conflicts keep the output with conflict markers labelled `workspace`, `base` and `main`, and still report the conflict.

- **Acceptance:** a table-driven test for every row, including a clean merge where both sides changed different lines and a conflicting one. The result manifest is valid: sorted, no duplicate paths.

### T3.2 Submitting landings

- **Depends on:** T3.1.
- **Build:** `avc land` runs `snapshot`, then refuses with exit 3 if the workspace already has a landing that is `queued`, `merging` or `testing`. If the snapshot equals the workspace's base, it prints "nothing to land" and exits 0. Otherwise it inserts a `queued` landing with `base_snapshot_id` = the workspace's base. `avc land-status` reads a landing; `--wait` polls every 2 seconds.
- **Acceptance:** tests for the duplicate refusal, nothing to land, and the status output in both formats.

### T3.3 Worker: merge and test

- **Depends on:** T3.2, T2.4. **Needs:** E9.
- **Build:** `avc worker`. At start, reset landings stuck in `merging` or `testing` back to `queued`. Loop: take the oldest `queued` landing inside a transaction and set it to `merging`. Merge with base = the landing's base, ours = the landing's snapshot, theirs = current main. Conflicts: set `conflict` with `detail` = JSON list of paths and reasons, and stop there. Clean: store the result manifest as a blob and set `testing`. Create a test tree (`POST /test-trees` when `AVCD_SOCKET` is set, otherwise a temporary directory filled with `materialize`). Run `AVC_TEST_CMD` with `sh -c` in that directory, with the time limit. Store stdout and stderr together as a blob in `test_log_hash`. Non-zero exit or timeout: set `failed`. Always remove the test tree. When the queue is empty, poll every 2 seconds.
- **Acceptance:** with fake test commands (`exit 0`, `exit 1`, and a `sleep` longer than the limit): a failure is recorded with its log; a timeout is recorded as failed; a conflict is recorded without running tests; a pass calls `advanceMain` (stubbed in this task).

### T3.4 Worker: advance main

- **Depends on:** T3.3, T2.2.
- **Build:** `advanceMain(landing, resultManifestHash)`. Insert a snapshot with `workspace_id` null, `parent_id` = current main snapshot and label `land #<id>`. Compare-and-swap ref `main` from the snapshot used in the merge. If the swap fails, set the landing back to `queued` so it is merged again on the next loop. On success, set the landing to `landed` with `result_snapshot_id` and `finished_at`, set the workspace to `landed`, call `POST /main/sync`, then run git export if it is configured. Skip the sync call when AVCD\_SOCKET is not set. A failed sync or export does not undo the landing; it is logged and retried on the next loop.
- **Acceptance:** two workspaces that change different files both land in order, and main contains both changes. Two workspaces that change the same lines: the first lands, the second ends in `conflict`. A simulated compare-and-swap failure leads to a second merge and then a landing.

### T3.5 Rebase

- **Depends on:** T3.1.
- **Build:** `avc rebase`. Record first. Merge with `mergeIntoWorkspace`, using base = the workspace's base, ours = its current state, theirs = current main. Write the result into the workspace: conflicting text files hold markers, delete-modify keeps the changed file, and a binary conflict keeps the workspace's version. Set `base_snapshot_id` to current main. Record the changes with tool name `avc-rebase`. Print the conflicts and exit 3 if there are any.
- **Acceptance:** after a rebase with no conflicts, the next `avc land` merges with no changes from main left to apply. A conflicting rebase writes markers with the three labels and exits 3.

### T3.6 Git export

- **Depends on:** T3.4. **Needs:** E10.
- **Build:** migration 2 adds `CREATE TABLE git_exports (snapshot_id INTEGER PRIMARY KEY REFERENCES snapshots(id), commit_sha TEXT NOT NULL, pushed_at TEXT);`. `avc import --git-sha <sha>` records the first main snapshot against that commit. `avc git-export` checks that `AVC_GIT_WORKTREE` is clean and on the last exported commit, and stops with an error if not. Then, for each main snapshot after the last exported one, following parent links: apply the manifest diff to the worktree, run `git add -A`, and `git commit` with author `<actor> <actor@avc.local>` and message `avc: land <workspace> (#<landing id>)`. The body lists the actor, the session ids and the operation id range. Insert a `git_exports` row. `--push` runs `git push origin HEAD:<branch>` and sets `pushed_at`.
- **Acceptance:** against a local bare repository, three landings give three commits, and checking out each commit and scanning it gives the matching snapshot's manifest. Running export again does nothing.

### T3.7 Agent workflow

- **Depends on:** T3.5, T1.9.
- **Build:** a Pi skill at `extension/pi/skills/avc-landing/SKILL.md` that tells agents how to finish a task: run the tests, `avc land`, `avc land-status --wait`. On conflict: `avc rebase`, fix the marked files, run the tests, land again. On failure: read the log that `land-status` prints, fix, land again. A task is complete only when `land-status` says landed. After landing, the workspace is finished and the next task starts in a new one. The skill describes workflow only, never project features or bugs.
- **Acceptance:** a test agent with the skill completes a small task all the way to `landed` without human help.

### T3.8 Cut-over trial

- **Depends on:** all earlier tasks. **Needs:** all E answers.
- **Build:** a trial on Pi Durable with three agents in separate clones, the real `AVC_TEST_CMD`, and export to a trial branch first (`git push origin HEAD:avc-trial`). Export to `main` only after the user approves. Write a rollback note: agents go back to git clones, and GitHub stays the source of truth until the trial passes.
- **Acceptance:** every landing leaves main passing its tests. There is one git commit per landing. No operation is lost: each agent's `avc log` matches its edits. The production stack on port 8787 is untouched. The user signs off.

## Risks and limits

The biggest open risk is storage growth: nothing is ever deleted in Phases 1 to 3.

| Risk | Effect | Mitigation |
| --- | --- | --- |
| The store grows forever | Every version of every file is kept | zstd compression; watch `zfs list -o used <parent>/store`; garbage collection after Phase 3 |
| Full scan after every bash call in Phase 1 | Slow on large trees | Size and mtime shortcut in T1.4; `zfs diff` in T2.5 |
| Pi changes its extension API | Recording stops after a Pi upgrade | Pin the Pi version in the agent image; T1.9 writes down the API names used |
| Landings run one at a time | Throughput is limited by test time | Fine for a few agents; batch landings later if the queue backs up |
| Merging is line-based | Two changes can merge cleanly and still break together | Tests run on every merged tree before `main` moves |
| Test runs collide on ports or Docker | Random test failures | The test command must choose free ports (E9) |
| `avc.db` is one file | Damage loses the index; blobs survive | WAL mode; ZFS snapshots and replication of the store dataset (E11) |
| Agents write secrets into the tree | They would be kept forever | Default ignores for `.env*`, `*.pem`, `*.key`, `id_rsa*` (T1.4) |
| `avc why` stops at the workspace's base | Lines from other agents' landed work show as "from base snapshot" | Follow landings across workspaces after Phase 3 |

Also left out on purpose: blob garbage collection, restoring files automatically when Pi's `/tree` moves to an earlier turn, batched landings, and access control beyond one shared token.
