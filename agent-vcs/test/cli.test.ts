import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const cli = join(root, "dist", "cli", "main.js");
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
  version: string;
};

function runAvc(args: string[], env: NodeJS.ProcessEnv) {
  return spawnSync(process.execPath, [cli, ...args], {
    encoding: "utf8",
    env,
  });
}

beforeAll(() => {
  execFileSync("npm", ["run", "build"], { cwd: root, stdio: "pipe" });
}, 120_000);

describe("avc cli scaffold (T1.1)", () => {
  it("--version prints the package version", () => {
    const r = runAvc(["--version"], { ...process.env });
    expect(r.status).toBe(0);
    expect(r.stdout.trim()).toBe(pkg.version);
  });

  it("a missing AVC_STORE gives exit code 1 and the expected message", () => {
    const env = { ...process.env };
    delete env.AVC_STORE;
    const r = runAvc(["status"], env);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("avc: usage: AVC_STORE is not set");
  });

  it("worker without AVC_TEST_CMD gives usage exit 1 (T3.3)", () => {
    const env = { ...process.env, AVC_STORE: "/tmp/avc-test-store" };
    delete env.AVC_TEST_CMD;
    const r = runAvc(["worker", "--once"], env);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("avc: usage: AVC_TEST_CMD is not set");
  });

  it("init-store twice succeeds, --json prints one JSON object (T1.2)", () => {
    const store = mkdtempSync(join(tmpdir(), "avc-cli-store-"));
    try {
      const env = { ...process.env, AVC_STORE: store };
      const first = runAvc(["init-store", "--json"], env);
      expect(first.status).toBe(0);
      const parsed = JSON.parse(first.stdout.trim()) as { schemaVersion: number };
      expect(parsed.schemaVersion).toBe(2);
      const second = runAvc(["init-store"], env);
      expect(second.status).toBe(0);
      expect(second.stdout).toContain("schema 2");
    } finally {
      rmSync(store, { recursive: true, force: true });
    }
  });

  it("--help lists the interface commands", () => {
    const r = runAvc(["--help"], { ...process.env });
    expect(r.status).toBe(0);
    for (const name of ["init-store", "import", "ws", "record", "snapshot", "status", "log", "history", "show", "diff", "why", "restore", "land", "land-status", "rebase", "worker", "git-export"]) {
      expect(r.stdout).toContain(name);
    }
  });
});
