import { describe, expect, it } from "vitest";
import {
  DEFAULT_MAX_FILE_BYTES,
  DEFAULT_TEST_TIMEOUT_SEC,
  DEFAULT_ZFS_BIN,
  readConfig,
  requireGitWorktree,
  requireStore,
  requireTestCmd,
  requireWsMountRoot,
  requireZfsParent,
} from "../src/core/config.js";
import { AvcError } from "../src/core/errors.js";

describe("readConfig", () => {
  it("defaults: actor from $USER, plan defaults for sizes and timeouts", () => {
    const cfg = readConfig({ USER: "alice" });
    expect(cfg.store).toBeNull();
    expect(cfg.actor).toBe("alice");
    expect(cfg.maxFileBytes).toBe(DEFAULT_MAX_FILE_BYTES);
    expect(cfg.testTimeoutSec).toBe(DEFAULT_TEST_TIMEOUT_SEC);
    expect(cfg.bin).toBe("avc");
    expect(cfg.workspace).toBeNull();
    expect(cfg.avcdSocket).toBeNull();
    expect(cfg.zfsParent).toBeNull();
    expect(cfg.zfsBin).toBe(DEFAULT_ZFS_BIN);
    expect(cfg.zfsMountBin).toBeNull();
  });

  it("reads the documented variables", () => {
    const cfg = readConfig({
      AVC_STORE: "/tmp/store",
      AVC_ACTOR: "agent_a",
      AVC_MAX_FILE_BYTES: "1024",
      AVC_BIN: "/opt/avc",
      AVC_WORKSPACE: "ws1",
      AVCD_SOCKET: "/tmp/avcd.sock",
      AVCD_TOKEN: "secret",
      AVC_ZFS_PARENT: "faststore/avc",
      AVC_ZFS_BIN: "/usr/local/bin/zfs-sudo",
      AVC_ZFS_MOUNT_BIN: "/usr/local/libexec/avc-zfs-mount",
      AVC_WS_MOUNT_ROOT: "/mnt/faststore/avc/ws",
      AVC_TEST_CMD: "npm test",
      AVC_TEST_TIMEOUT_SEC: "60",
      AVC_GIT_WORKTREE: "/tmp/wt",
    });
    expect(cfg.store).toBe("/tmp/store");
    expect(cfg.actor).toBe("agent_a");
    expect(cfg.maxFileBytes).toBe(1024);
    expect(cfg.bin).toBe("/opt/avc");
    expect(cfg.workspace).toBe("ws1");
    expect(cfg.avcdSocket).toBe("/tmp/avcd.sock");
    expect(cfg.avcdToken).toBe("secret");
    expect(cfg.zfsParent).toBe("faststore/avc");
    expect(cfg.zfsBin).toBe("/usr/local/bin/zfs-sudo");
    expect(cfg.zfsMountBin).toBe("/usr/local/libexec/avc-zfs-mount");
    expect(cfg.wsMountRoot).toBe("/mnt/faststore/avc/ws");
    expect(cfg.testCmd).toBe("npm test");
    expect(cfg.testTimeoutSec).toBe(60);
    expect(cfg.gitWorktree).toBe("/tmp/wt");
  });

  it("empty strings count as unset", () => {
    const cfg = readConfig({ AVC_STORE: "", AVC_WORKSPACE: "" });
    expect(cfg.store).toBeNull();
    expect(cfg.workspace).toBeNull();
  });

  it.each(["AVC_MAX_FILE_BYTES", "AVC_TEST_TIMEOUT_SEC"])(
    "rejects a non-positive %s with a usage error",
    (name) => {
      for (const bad of ["0", "-1", "abc", "1.5"]) {
        try {
          readConfig({ [name]: bad });
          expect.unreachable(`${name}=${bad} should throw`);
        } catch (err) {
          expect(err).toBeInstanceOf(AvcError);
          expect((err as AvcError).exitCode).toBe(1);
          expect((err as AvcError).message).toContain(name);
        }
      }
    },
  );
});

describe("require*", () => {
  it("requireStore names AVC_STORE in the error", () => {
    expect(requireStore(readConfig({ AVC_STORE: "/tmp/s" }))).toBe("/tmp/s");
    try {
      requireStore(readConfig({}));
      expect.unreachable("should throw");
    } catch (err) {
      expect(err).toBeInstanceOf(AvcError);
      expect((err as AvcError).exitCode).toBe(1);
      expect((err as AvcError).message).toContain("AVC_STORE is not set");
    }
  });

  it("requireZfsParent / requireWsMountRoot / requireTestCmd / requireGitWorktree name their variable", () => {
    const empty = readConfig({});
    expect(() => requireZfsParent(empty)).toThrow("AVC_ZFS_PARENT is not set");
    expect(() => requireWsMountRoot(empty)).toThrow("AVC_WS_MOUNT_ROOT is not set");
    expect(() => requireTestCmd(empty)).toThrow("AVC_TEST_CMD is not set");
    expect(() => requireGitWorktree(empty)).toThrow("AVC_GIT_WORKTREE is not set");
  });
});
