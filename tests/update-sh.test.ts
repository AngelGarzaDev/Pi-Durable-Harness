// AU3: scripts/update.sh exercised end-to-end against stubbed docker/cosign
// binaries on PATH (no real Docker needed). The rollback drill uses a stub
// whose first `up` reports unhealthy and corrupts a data marker, proving the
// pre-update backup is restored before the previous release comes back.

import assert from "node:assert/strict";
import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const REPO = "ghcr.io/angelgarzadev/pi-durable-harness";
const digest = (ch: string): string => `sha256:${ch.repeat(64)}`;

function imageSet(ch: string) {
  return {
    app: { repository: `${REPO}/app`, digest: digest(ch) },
    runner: { repository: `${REPO}/runner`, digest: digest(ch) },
    browser: { repository: `${REPO}/browser`, digest: digest(ch) },
    portal: { repository: `${REPO}/portal`, digest: digest(ch) },
    egress: { repository: `${REPO}/egress`, digest: digest(ch) },
  };
}

function manifest(version: string, ch: string, extra: Record<string, unknown> = {}) {
  return {
    version,
    channel: "stable",
    gitSha: "abc1234",
    dataVersion: 1,
    signaturesVerified: true,
    images: imageSet(ch),
    ...extra,
  };
}

const DOCKER_STUB = `#!/usr/bin/env bash
printf 'docker %s\\n' "$*" >> "$STUB_LOG"
verb=""
for a in "$@"; do
  case "$a" in up|ps|pull|stop) verb="$a" ;; esac
done
if [ "\${1:-}" = "compose" ]; then
  case "$verb" in
    up)
      n=0
      [ -f "$STUB_DIR/up-count" ] && n=$(cat "$STUB_DIR/up-count")
      n=$((n + 1))
      printf '%s' "$n" > "$STUB_DIR/up-count"
      if [ -f "$STUB_DIR/force-unhealthy-first-up" ] && [ "$n" = "1" ]; then
        printf 'corrupted\\n' >> "$PDW_APP_DATA_DIR/marker.txt"
      fi
      ;;
    ps) printf 'cid-%s\\n' "\${@: -1}" ;;
  esac
elif [ "\${1:-}" = "inspect" ]; then
  n=0
  [ -f "$STUB_DIR/up-count" ] && n=$(cat "$STUB_DIR/up-count")
  if [ -f "$STUB_DIR/force-unhealthy-first-up" ] && [ "$n" -lt 2 ]; then
    echo unhealthy
  else
    echo healthy
  fi
elif [ "\${1:-}" = "volume" ]; then
  printf '%s\\n' "$STUB_DIR/volumes/\${@: -1}"
fi
exit 0
`;

const COSIGN_STUB = `#!/usr/bin/env bash
printf 'cosign %s\\n' "$*" >> "$STUB_LOG"
code=0
[ -f "$STUB_DIR/cosign-exit" ] && code=$(cat "$STUB_DIR/cosign-exit")
exit "$code"
`;

interface Fixture {
  dir: string;
  stateDir: string;
  backupDir: string;
  appData: string;
  portalState: string;
  logFile: string;
  run: (
    args: string[],
    extraEnv?: Record<string, string>,
  ) => SpawnSyncReturns<string>;
  readLog: () => string;
  writeManifest: (name: string, value: unknown) => string;
}

function fixture(): Fixture {
  const dir = mkdtempSync(join(tmpdir(), "pdw-update-"));
  const bin = join(dir, "bin");
  const stateDir = join(dir, "state");
  const backupDir = join(stateDir, "backups");
  const appData = join(dir, "app-data");
  const portalState = join(dir, "portal-state");
  const logFile = join(dir, "stub.log");
  mkdirSync(bin, { recursive: true });
  mkdirSync(appData, { recursive: true });
  mkdirSync(portalState, { recursive: true });
  writeFileSync(join(appData, "marker.txt"), "old-data\n");
  writeFileSync(join(portalState, "state.txt"), "portal-old\n");
  for (const [name, body] of [
    ["docker", DOCKER_STUB],
    ["cosign", COSIGN_STUB],
  ] as const) {
    const path = join(bin, name);
    writeFileSync(path, body);
    chmodSync(path, 0o755);
  }

  const run = (args: string[], extraEnv: Record<string, string> = {}) =>
    spawnSync("bash", [join(ROOT, "scripts", "update.sh"), ...args], {
      encoding: "utf8",
      timeout: 60_000,
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH ?? ""}`,
        STUB_DIR: dir,
        STUB_LOG: logFile,
        PDW_PROJECT: "testproj",
        PDW_UPDATE_STATE_DIR: stateDir,
        PDW_UPDATE_BACKUP_DIR: backupDir,
        PDW_COMPOSE_FILE: join(ROOT, "compose.registry.yaml"),
        PDW_BASE_COMPOSE_FILE: join(ROOT, "compose.yaml"),
        PDW_APP_DATA_DIR: appData,
        PDW_PORTAL_STATE_DIR: portalState,
        PDW_HEALTH_TIMEOUT_S: "6",
        ...extraEnv,
      },
    });

  return {
    dir,
    stateDir,
    backupDir,
    appData,
    portalState,
    logFile,
    run,
    readLog: () => (existsSync(logFile) ? readFileSync(logFile, "utf8") : ""),
    writeManifest: (name, value) => {
      const path = join(dir, name);
      writeFileSync(path, JSON.stringify(value, null, 2));
      return path;
    },
  };
}

function bootstrap(fx: Fixture): void {
  const oldPath = fx.writeManifest("old.json", manifest("1.0.0", "a"));
  const res = fx.run(["--init-current", oldPath]);
  assert.equal(res.status, 0, `${res.stdout}\n${res.stderr}`);
}

describe("AU3 pin-images helper", () => {
  it("rewrites all five image lines to digest refs", () => {
    const fx = fixture();
    const candPath = fx.writeManifest("cand.json", manifest("1.1.0", "b"));
    const res = spawnSync(
      "node",
      [
        join(ROOT, "scripts", "pin-images.mjs"),
        candPath,
        join(ROOT, "compose.registry.yaml"),
      ],
      { encoding: "utf8" },
    );
    assert.equal(res.status, 0, res.stderr);
    for (const svc of ["app", "runner", "browser", "portal", "egress"]) {
      assert.ok(
        res.stdout.includes(`${REPO}/${svc}@${digest("b")}`),
        `missing pinned ${svc} line`,
      );
    }
    assert.ok(!res.stdout.includes("${PDW_VERSION"));
  });
});

describe("AU3 update.sh (stubbed docker/cosign)", () => {
  it("dry-run applies nothing and runs no Docker commands", () => {
    const fx = fixture();
    const candPath = fx.writeManifest("cand.json", manifest("1.1.0", "b"));
    const res = fx.run(["--manifest", candPath, "--dry-run"]);
    assert.equal(res.status, 0, `${res.stdout}\n${res.stderr}`);
    assert.match(res.stdout, /dry-run/);
    assert.match(res.stdout, /NOT verified/, "dry-run must not imply signature verification");
    assert.equal(fx.readLog(), "");
    assert.equal(existsSync(fx.stateDir), false, "dry-run creates no state directory");
  });

  it("applies a signed update: backup, pinned compose, state rotation", () => {
    const fx = fixture();
    bootstrap(fx);
    const candPath = fx.writeManifest("cand.json", manifest("1.1.0", "b"));
    const res = fx.run(["--manifest", candPath]);
    assert.equal(res.status, 0, `${res.stdout}\n${res.stderr}`);

    const current = JSON.parse(readFileSync(join(fx.stateDir, "current.json"), "utf8"));
    assert.equal(current.version, "1.1.0");
    assert.equal(current.images.app.digest, digest("b"));
    const previous = JSON.parse(readFileSync(join(fx.stateDir, "previous.json"), "utf8"));
    assert.equal(previous.version, "1.0.0");

    const pinned = readFileSync(join(fx.stateDir, "compose.pinned.yaml"), "utf8");
    assert.ok(pinned.includes(`${REPO}/app@${digest("b")}`));

    const backups = readdirSync(fx.backupDir).filter((f) => f.endsWith(".tar.gz"));
    assert.equal(backups.length, 1);

    const log = fx.readLog();
    assert.match(log, /cosign verify/);
    assert.match(log, /--certificate-identity-regexp/, "keyless verify pins the publish workflow identity");
    assert.match(log, /--certificate-oidc-issuer/, "keyless verify pins the GitHub OIDC issuer");
    assert.match(log, /-f .*compose\.yaml -f .*compose\.pinned\.yaml pull/, "pull pairs base compose with the pinned override");
    assert.match(log, /pull/);
    assert.match(log, /up -d --no-build/);
    assert.match(log, /stop/);
  });

  it("refuses an unverified manifest before touching Docker", () => {
    const fx = fixture();
    bootstrap(fx);
    const candPath = fx.writeManifest(
      "cand.json",
      manifest("1.1.0", "b", { signaturesVerified: false }),
    );
    const res = fx.run(["--manifest", candPath]);
    assert.equal(res.status, 3, `${res.stdout}\n${res.stderr}`);
    assert.ok(!/docker .* up/.test(fx.readLog()));
  });

  it("fails closed when cosign verification fails", () => {
    const fx = fixture();
    bootstrap(fx);
    writeFileSync(join(fx.dir, "cosign-exit"), "1");
    const candPath = fx.writeManifest("cand.json", manifest("1.1.0", "b"));
    const res = fx.run(["--manifest", candPath]);
    assert.notEqual(res.status, 0);
    assert.match(fx.readLog(), /cosign verify/);
    assert.ok(!/docker .* up/.test(fx.readLog()));
    const current = JSON.parse(readFileSync(join(fx.stateDir, "current.json"), "utf8"));
    assert.equal(current.version, "1.0.0");
  });

  it("notify mode never applies", () => {
    const fx = fixture();
    bootstrap(fx);
    const candPath = fx.writeManifest("cand.json", manifest("1.1.0", "b"));
    const res = fx.run(["--manifest", candPath], { PDW_UPDATE_MODE: "notify" });
    assert.equal(res.status, 3, `${res.stdout}\n${res.stderr}`);
    assert.ok(!/docker .* up/.test(fx.readLog()));
  });

  it("rollback drill: unhealthy candidate restores backup and previous digests", () => {
    const fx = fixture();
    bootstrap(fx);
    writeFileSync(join(fx.dir, "force-unhealthy-first-up"), "");
    const candPath = fx.writeManifest(
      "cand.json",
      manifest("1.1.0", "b", { dataVersion: 2 }),
    );
    const res = fx.run(["--manifest", candPath], { PDW_HEALTH_TIMEOUT_S: "4" });
    assert.equal(res.status, 4, `${res.stdout}\n${res.stderr}`);

    // State still describes the previous release...
    const current = JSON.parse(readFileSync(join(fx.stateDir, "current.json"), "utf8"));
    assert.equal(current.version, "1.0.0");
    // ...the corrupted marker was rolled back from the backup...
    assert.equal(readFileSync(join(fx.appData, "marker.txt"), "utf8"), "old-data\n");
    // ...and the stack was brought up twice: candidate, then rollback.
    const ups = fx.readLog().match(/up -d --no-build/g) ?? [];
    assert.ok(ups.length >= 2, fx.readLog());
    const backups = readdirSync(fx.backupDir).filter((f) => f.endsWith(".tar.gz"));
    assert.equal(backups.length, 1);
  });
});
