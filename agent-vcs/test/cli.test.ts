import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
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

  it("with AVC_STORE set, a scaffold command reports not implemented (exit 5)", () => {
    const r = runAvc(["status"], { ...process.env, AVC_STORE: "/tmp/avc-test-store" });
    expect(r.status).toBe(5);
    expect(r.stderr).toContain("avc: internal: command not implemented yet: status");
  });

  it("--help lists the interface commands", () => {
    const r = runAvc(["--help"], { ...process.env });
    expect(r.status).toBe(0);
    for (const name of ["init-store", "import", "ws", "record", "snapshot", "status", "log", "history", "show", "diff", "why", "restore", "land", "land-status", "rebase", "worker", "git-export"]) {
      expect(r.stdout).toContain(name);
    }
  });
});
