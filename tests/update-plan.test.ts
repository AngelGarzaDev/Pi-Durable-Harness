// AU3: pure planner decisions (src/update-plan.ts) + its CLI wrapper.
// The shell orchestration is covered in tests/update-sh.test.ts.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  normalizeRelease,
  planRollback,
  planUpdate,
  type ReleaseState,
  type UpdateManifest,
  type UpdatePlanInput,
} from "../src/update-plan.js";

const REPO = "ghcr.io/angelgarzadev/pi-durable-harness";
const digest = (ch: string): string => `sha256:${ch.repeat(64)}`;

function imageSet(ch: string): UpdateManifest["images"] {
  return {
    app: { repository: `${REPO}/app`, digest: digest(ch) },
    runner: { repository: `${REPO}/runner`, digest: digest(ch) },
    browser: { repository: `${REPO}/browser`, digest: digest(ch) },
    portal: { repository: `${REPO}/portal`, digest: digest(ch) },
    egress: { repository: `${REPO}/egress`, digest: digest(ch) },
  };
}

function candidate(overrides: UpdateManifest = {}): UpdateManifest {
  return {
    version: "1.1.0",
    channel: "stable",
    gitSha: "abc1234",
    dataVersion: 1,
    signaturesVerified: true,
    images: imageSet("b"),
    ...overrides,
  };
}

function current(overrides: UpdateManifest = {}): ReleaseState {
  return normalizeRelease({
    version: "1.0.0",
    channel: "stable",
    gitSha: "def5678",
    dataVersion: 1,
    images: imageSet("a"),
    ...overrides,
  });
}

function plan(overrides: Partial<UpdatePlanInput> = {}) {
  return planUpdate({
    mode: "auto",
    channel: "stable",
    candidate: candidate(),
    current: current(),
    ...overrides,
  });
}

describe("AU3 update planner", () => {
  it("applies a newer signed stable release", () => {
    const p = plan();
    assert.equal(p.action, "apply");
    assert.equal(p.fromVersion, "1.0.0");
    assert.equal(p.toVersion, "1.1.0");
    assert.equal(p.restoreBackupOnRollback, false);
    assert.equal(p.digestSet?.app, digest("b"));
  });

  it("reports already-current for an identical digest set", () => {
    const p = plan({ candidate: candidate({ images: imageSet("a") }) });
    assert.equal(p.action, "already-current");
    assert.equal(p.toVersion, "1.0.0");
  });

  it("refuses a missing or malformed digest", () => {
    const images = imageSet("b");
    delete images.portal;
    const p = plan({ candidate: candidate({ images }) });
    assert.equal(p.action, "refuse");
    assert.ok(p.reasons.includes("missing-or-invalid-digest:portal"));

    const bad = plan({
      candidate: candidate({
        images: { ...imageSet("b"), app: { repository: `${REPO}/app`, digest: "sha256:nope" } },
      }),
    });
    assert.equal(bad.action, "refuse");
    assert.ok(bad.reasons.includes("missing-or-invalid-digest:app"));
  });

  it("refuses downgrades and major jumps without opt-in", () => {
    const down = plan({ candidate: candidate({ version: "0.9.0" }) });
    assert.equal(down.action, "refuse");
    assert.ok(down.reasons.includes("downgrade-refused"));

    const major = plan({ candidate: candidate({ version: "2.0.0" }) });
    assert.equal(major.action, "refuse");
    assert.ok(major.reasons.includes("major-upgrade-refused"));

    const majorOk = plan({
      candidate: candidate({ version: "2.0.0" }),
      allowMajor: true,
    });
    assert.equal(majorOk.action, "apply");
  });

  it("refuses when current is below minFromVersion", () => {
    const p = plan({
      candidate: candidate({ version: "1.2.0", minFromVersion: "1.1.0" }),
    });
    assert.equal(p.action, "refuse");
    assert.ok(p.reasons.includes("below-min-from-version"));
  });

  it("refuses channel mismatch, non-auto modes, and unverified signatures", () => {
    const chan = plan({ candidate: candidate({ channel: "main" }) });
    assert.equal(chan.action, "refuse");
    assert.ok(chan.reasons.some((r) => r.startsWith("channel-mismatch")));

    for (const mode of ["off", "notify"] as const) {
      const p = plan({ mode });
      assert.equal(p.action, "refuse");
      assert.ok(p.reasons.includes(`update-mode-${mode}-does-not-apply`));
    }

    const unsigned = plan({ candidate: candidate({ signaturesVerified: false }) });
    assert.equal(unsigned.action, "refuse");
    assert.ok(unsigned.reasons.includes("signatures-not-verified"));

    const waived = plan({
      candidate: candidate({ signaturesVerified: false }),
      requireSignatures: false,
    });
    assert.equal(waived.action, "apply");
  });

  it("refuses manualActionRequired releases", () => {
    const p = plan({ candidate: candidate({ manualActionRequired: "rotate token" }) });
    assert.equal(p.action, "refuse");
    assert.ok(p.reasons.some((r) => r.startsWith("manual-action-required")));
  });

  it("checks free space against manifest and input requirements", () => {
    const p = plan({
      candidate: candidate({ requiredBytes: 10_000 }),
      freeBytes: 5_000,
    });
    assert.equal(p.action, "refuse");
    assert.ok(p.reasons.includes("insufficient-free-space"));

    const ok = plan({
      candidate: candidate({ requiredBytes: 10_000 }),
      freeBytes: 20_000,
    });
    assert.equal(ok.action, "apply");
  });

  it("flags data migrations and refuses data downgrades", () => {
    const mig = plan({ candidate: candidate({ dataVersion: 2 }) });
    assert.equal(mig.action, "apply");
    assert.equal(mig.dataMigration.restoreBackupOnRollback, true);
    assert.equal(mig.restoreBackupOnRollback, true);

    const down = plan({ candidate: candidate({ dataVersion: 0 }) });
    assert.equal(down.action, "refuse");
    assert.ok(down.reasons.includes("data-version-downgrade-refused"));
  });

  it("applies non-semver preview builds by digest change alone", () => {
    const cur = current({ version: "main-aaa1111" });
    const p = plan({
      current: cur,
      candidate: candidate({ version: "main-bbb2222", channel: "main" }),
      channel: "main",
    });
    assert.equal(p.action, "apply");

    const same = plan({
      current: cur,
      candidate: candidate({
        version: "main-bbb2222",
        channel: "main",
        images: imageSet("a"),
      }),
      channel: "main",
    });
    assert.equal(same.action, "already-current");
  });

  it("refuses a present-but-invalid minFromVersion instead of ignoring it", () => {
    const p = plan({
      candidate: candidate({ version: "1.2.0", minFromVersion: "not-semver" }),
    });
    assert.equal(p.action, "refuse");
    assert.ok(p.reasons.includes("invalid-min-from-version"));
  });

  it("refuses a non-semver candidate on the stable channel", () => {
    const p = plan({ candidate: candidate({ version: "main-bbb2222" }) });
    assert.equal(p.action, "refuse");
    assert.ok(p.reasons.includes("invalid-stable-version"));
  });

  it("normalizeRelease throws on missing version or invalid dataVersion (no laundering to unknown/0)", () => {
    assert.throws(() => normalizeRelease({ channel: "stable", images: imageSet("a") }), /missing-or-invalid-version/);
    assert.throws(
      () => normalizeRelease({ version: "1.0.0", channel: "stable", dataVersion: Number.NaN, images: imageSet("a") }),
      /invalid-data-version/,
    );
  });

  it("already-current keeps refusal-grade reasons visible", () => {
    const p = plan({ mode: "notify", candidate: candidate({ images: imageSet("a") }) });
    assert.equal(p.action, "already-current");
    assert.ok(p.reasons.includes("update-mode-notify-does-not-apply"));
  });

  it("planRollback with invalid candidate dataVersion fails towards restoring the backup", () => {
    const prev = current();
    const rb = planRollback(prev, candidate({ dataVersion: Number.NaN }));
    assert.equal(rb.action, "rollback");
    assert.equal(rb.restoreBackup, true);
  });

  it("applies on bootstrap when nothing is installed", () => {
    const p = plan({ current: null });
    assert.equal(p.action, "apply");
    assert.equal(p.fromVersion, null);
    assert.equal(p.restoreBackupOnRollback, false);
  });

  it("plans rollback with backup restore only after data migration", () => {
    const prev = current();
    const migrated = planRollback(prev, candidate({ dataVersion: 3 }));
    assert.equal(migrated.action, "rollback");
    assert.equal(migrated.restoreBackup, true);
    assert.equal(migrated.toVersion, "1.0.0");

    const plain = planRollback(prev, candidate());
    assert.equal(plain.action, "rollback");
    assert.equal(plain.restoreBackup, false);

    const none = planRollback(null, candidate());
    assert.equal(none.action, "refuse");
    assert.ok(none.reasons.includes("no-previous-release"));
  });

  it("CLI wrapper prints the plan and uses exit codes 0 / 3", () => {
    const dir = mkdtempSync(join(tmpdir(), "pdw-plan-"));
    const candPath = join(dir, "candidate.json");
    const curPath = join(dir, "current.json");
    writeFileSync(candPath, JSON.stringify(candidate()));
    writeFileSync(curPath, JSON.stringify(current()));

    const root = fileURLToPath(new URL("..", import.meta.url));
    const tsx = join(root, "node_modules", ".bin", "tsx");
    const cli = join(root, "scripts", "update-plan.ts");

    const ok = spawnSync(tsx, [cli, "--plan", candPath, curPath], {
      encoding: "utf8",
    });
    assert.equal(ok.status, 0, ok.stderr);
    assert.equal(JSON.parse(ok.stdout).action, "apply");

    const refused = spawnSync(tsx, [cli, "--plan", candPath, curPath], {
      encoding: "utf8",
      env: { ...process.env, PDW_UPDATE_MODE: "off" },
    });
    assert.equal(refused.status, 3, refused.stderr);
    assert.equal(JSON.parse(refused.stdout).action, "refuse");
  });
});
