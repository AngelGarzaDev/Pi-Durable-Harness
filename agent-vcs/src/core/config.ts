/**
 * Environment configuration for avc (docs/AGENT-VCS.md, "Environment
 * variables"). SQLite is the built-in node:sqlite (Node >= 22.5); the
 * plan's better-sqlite3 dependency was dropped in the Phase 0 amendments.
 */
import { userInfo } from "node:os";
import { usageError } from "./errors.js";

export const DEFAULT_MAX_FILE_BYTES = 52428800; // 50 MiB
export const DEFAULT_TEST_TIMEOUT_SEC = 1800;
export const DEFAULT_ZFS_BIN = "zfs";

export interface AvcConfig {
  /** AVC_STORE — store directory. Required by every store command. */
  store: string | null;
  /** AVC_ACTOR — actor for new workspaces. Default $USER. */
  actor: string;
  /** AVC_MAX_FILE_BYTES — larger files are skipped by scan. */
  maxFileBytes: number;
  /** AVC_BIN — path to the avc command (extension). Default "avc". */
  bin: string;
  /** AVC_WORKSPACE — workspace name (extension). Unset: no-op. */
  workspace: string | null;
  /** AVCD_SOCKET — avcd Unix socket. Set: Phase 2 behavior is on. */
  avcdSocket: string | null;
  /** AVCD_TOKEN — shared secret sent as Authorization: Bearer. */
  avcdToken: string | null;
  /** AVC_ZFS_PARENT — parent dataset, e.g. faststore/avc. Required for avcd. */
  zfsParent: string | null;
  /** AVC_ZFS_BIN — zfs executable avcd runs. Default "zfs"; point at a wrapper
   * script (e.g. one exec'ing `sudo -n zfs`) when avcd is not root. */
  zfsBin: string;
  /** AVC_ZFS_MOUNT_BIN — helper binary used ONLY for `zfs mount`/`unmount`
   * when avcd runs unprivileged (delegated admin cannot mount into the
   * host namespace on Linux). Null: mounts use AVC_ZFS_BIN. */
  zfsMountBin: string | null;
  /** AVC_WS_MOUNT_ROOT — host directory where workspace clones mount. */
  wsMountRoot: string | null;
  /** AVC_TEST_CMD — shell command that tests a candidate tree. Required for worker. */
  testCmd: string | null;
  /** AVC_TEST_TIMEOUT_SEC — test time limit in seconds. */
  testTimeoutSec: number;
  /** AVC_GIT_WORKTREE — git checkout used for export. Required for git-export. */
  gitWorktree: string | null;
}

function positiveIntOrDefault(
  name: string,
  raw: string | undefined,
  fallback: number,
): number {
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n <= 0) {
    throw usageError(`${name} must be a positive integer, got ${JSON.stringify(raw)}`);
  }
  return n;
}

function nonEmpty(raw: string | undefined): string | null {
  return raw === undefined || raw === "" ? null : raw;
}

function defaultActor(env: NodeJS.ProcessEnv): string {
  const fromEnv = nonEmpty(env.USER);
  if (fromEnv !== null) return fromEnv;
  try {
    return userInfo().username || "unknown";
  } catch {
    return "unknown";
  }
}

/** Read config from env (defaults to process.env). Pure: no filesystem access. */
export function readConfig(env: NodeJS.ProcessEnv = process.env): AvcConfig {
  return {
    store: nonEmpty(env.AVC_STORE),
    actor: nonEmpty(env.AVC_ACTOR) ?? defaultActor(env),
    maxFileBytes: positiveIntOrDefault(
      "AVC_MAX_FILE_BYTES",
      env.AVC_MAX_FILE_BYTES,
      DEFAULT_MAX_FILE_BYTES,
    ),
    bin: nonEmpty(env.AVC_BIN) ?? "avc",
    workspace: nonEmpty(env.AVC_WORKSPACE),
    avcdSocket: nonEmpty(env.AVCD_SOCKET),
    avcdToken: nonEmpty(env.AVCD_TOKEN),
    zfsParent: nonEmpty(env.AVC_ZFS_PARENT),
    zfsBin: nonEmpty(env.AVC_ZFS_BIN) ?? DEFAULT_ZFS_BIN,
    zfsMountBin: nonEmpty(env.AVC_ZFS_MOUNT_BIN),
    wsMountRoot: nonEmpty(env.AVC_WS_MOUNT_ROOT),
    testCmd: nonEmpty(env.AVC_TEST_CMD),
    testTimeoutSec: positiveIntOrDefault(
      "AVC_TEST_TIMEOUT_SEC",
      env.AVC_TEST_TIMEOUT_SEC,
      DEFAULT_TEST_TIMEOUT_SEC,
    ),
    gitWorktree: nonEmpty(env.AVC_GIT_WORKTREE),
  };
}

/** Every store command needs AVC_STORE; --version/--help do not. */
export function requireStore(cfg: AvcConfig): string {
  if (cfg.store === null) {
    throw usageError(
      "AVC_STORE is not set (set AVC_STORE to the store directory, e.g. AVC_STORE=$HOME/.avc-store avc init-store)",
    );
  }
  return cfg.store;
}

export function requireZfsParent(cfg: AvcConfig): string {
  if (cfg.zfsParent === null) {
    throw usageError("AVC_ZFS_PARENT is not set (parent dataset for avcd, e.g. faststore/avc)");
  }
  return cfg.zfsParent;
}

export function requireWsMountRoot(cfg: AvcConfig): string {
  if (cfg.wsMountRoot === null) {
    throw usageError("AVC_WS_MOUNT_ROOT is not set (host directory where workspace clones mount)");
  }
  return cfg.wsMountRoot;
}

export function requireTestCmd(cfg: AvcConfig): string {
  if (cfg.testCmd === null) {
    throw usageError("AVC_TEST_CMD is not set (shell command that tests a candidate tree)");
  }
  return cfg.testCmd;
}

export function requireGitWorktree(cfg: AvcConfig): string {
  if (cfg.gitWorktree === null) {
    throw usageError("AVC_GIT_WORKTREE is not set (git checkout used for export)");
  }
  return cfg.gitWorktree;
}
