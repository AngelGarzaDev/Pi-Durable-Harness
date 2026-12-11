// AU2 manifest producer (scripts/release-manifest.mjs): the live-test finding was that
// nothing ever published update-manifest.json, so both channel URLs 404'd forever.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { planUpdate } from "../src/update-plan.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = join(ROOT, "scripts", "release-manifest.mjs");
const digest = (ch: string): string => `sha256:${ch.repeat(64)}`;
const SHA = "a".repeat(40);

function run(...args: string[]) {
  return spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8" });
}

function digests(ch = "b"): string[] {
  return ["app", "runner", "browser", "portal", "egress"].flatMap((svc) => [
    "--digest",
    `${svc}=${digest(ch)}`,
  ]);
}

describe("release-manifest producer", () => {
  it("builds a stable manifest the planner accepts for bootstrap apply", () => {
    const res = run(
      "--version", "1.3.0", "--channel", "stable", "--git-sha", SHA,
      "--release-url", "https://github.com/AngelGarzaDev/Pi-Durable-Harness/releases/tag/v1.3.0",
      ...digests(),
    );
    assert.equal(res.status, 0, res.stderr);
    const manifest = JSON.parse(res.stdout);
    assert.equal(manifest.version, "1.3.0");
    assert.equal(manifest.channel, "stable");
    assert.equal(manifest.signaturesVerified, true);
    assert.equal(manifest.manualActionRequired, false);
    assert.equal(manifest.images.app.repository, "ghcr.io/angelgarzadev/pi-durable-harness/app");
    assert.equal(manifest.images.portal.digest, digest("b"));

    const plan = planUpdate({
      mode: "auto", channel: "stable", candidate: manifest, current: null,
    });
    assert.equal(plan.action, "apply", JSON.stringify(plan));
  });

  it("builds a main-channel manifest (main-<shortsha>) the planner accepts", () => {
    const res = run(
      "--version", "main-abc1234", "--channel", "main", "--git-sha", SHA,
      "--release-url", "https://github.com/AngelGarzaDev/Pi-Durable-Harness/actions/runs/1",
      "--data-version", "2",
      ...digests("c"),
    );
    assert.equal(res.status, 0, res.stderr);
    const manifest = JSON.parse(res.stdout);
    assert.equal(manifest.dataVersion, 2);
    const plan = planUpdate({
      mode: "auto", channel: "main", candidate: manifest, current: null,
    });
    assert.equal(plan.action, "apply", JSON.stringify(plan));
  });

  it("refuses malformed input and prints nothing to stdout", () => {
    const cases: string[][] = [
      // stable with non-semver version
      ["--version", "main-abc1234", "--channel", "stable", "--git-sha", SHA, "--release-url", "https://x.test/r", ...digests()],
      // main with semver version
      ["--version", "1.3.0", "--channel", "main", "--git-sha", SHA, "--release-url", "https://x.test/r", ...digests()],
      // missing portal digest
      ["--version", "1.3.0", "--channel", "stable", "--git-sha", SHA, "--release-url", "https://x.test/r",
        "--digest", `app=${digest("b")}`, "--digest", `runner=${digest("b")}`, "--digest", `browser=${digest("b")}`],
      // bad digest
      ["--version", "1.3.0", "--channel", "stable", "--git-sha", SHA, "--release-url", "https://x.test/r",
        "--digest", "app=sha256:nope", "--digest", `runner=${digest("b")}`, "--digest", `browser=${digest("b")}`, "--digest", `portal=${digest("b")}`],
      // bad channel / bad sha / bad url / bad data-version
      ["--version", "1.3.0", "--channel", "beta", "--git-sha", SHA, "--release-url", "https://x.test/r", ...digests()],
      ["--version", "1.3.0", "--channel", "stable", "--git-sha", "zz", "--release-url", "https://x.test/r", ...digests()],
      ["--version", "1.3.0", "--channel", "stable", "--git-sha", SHA, "--release-url", "javascript:alert(1)", ...digests()],
      ["--version", "1.3.0", "--channel", "stable", "--git-sha", SHA, "--release-url", "https://x.test/r", "--data-version", "-1", ...digests()],
    ];
    for (const args of cases) {
      const res = run(...args);
      assert.notEqual(res.status, 0, args.join(" "));
      assert.equal(res.stdout, "", `nothing on stdout for: ${args.join(" ")}`);
    }
  });
});
