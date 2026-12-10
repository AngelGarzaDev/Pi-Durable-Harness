import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (rel: string) => readFileSync(new URL(`../${rel}`, import.meta.url), "utf8");

const service = read("deploy/systemd/pdw-update.service");
const timer = read("deploy/systemd/pdw-update.timer");
const envExample = read("deploy/systemd/pdw-update.env.example");
const readme = read("deploy/systemd/README.md");
const updateSh = read("scripts/update.sh");

test("AU5 service: oneshot host-side updater, manifest from env file, no socket", () => {
  assert.match(service, /^Type=oneshot$/m);
  assert.match(service, /^ExecStart=.*scripts\/update\.sh --manifest \$\{PDW_MANIFEST_URL\}$/m);
  assert.match(service, /^EnvironmentFile=-/m);
  assert.match(service, /^User=/m);
  assert.match(service, /^WorkingDirectory=\//m);
  assert.match(service, /^TimeoutStartSec=/m);
  assert.match(service, /^ExecStartPre=.*test -n/m, "fails fast when PDW_MANIFEST_URL is unset instead of updating with an empty manifest");
  // D4: the updater never talks to Docker from inside the app containers.
  assert.doesNotMatch(service, /docker\.sock/);
  assert.doesNotMatch(readme, /docker\.sock.*mount|mount.*docker\.sock/i);
});

test("AU5 timer: weekly, jittered, persistent, wired to the service", () => {
  assert.match(timer, /^\[Timer\]$/m);
  assert.match(timer, /^OnCalendar=.*$/m);
  assert.match(timer, /^RandomizedDelaySec=/m);
  assert.match(timer, /^Persistent=true$/m);
  assert.match(timer, /^Unit=pdw-update\.service$/m);
  assert.match(timer, /^\[Install\]$/m);
  assert.match(timer, /^WantedBy=timers\.target$/m);
});

test("AU5 env example: safe defaults, every PDW_* name is read by update.sh or the service", () => {
  assert.match(envExample, /^PDW_PROJECT=pi-durable-web$/m);
  assert.match(envExample, /^PDW_UPDATE_MODE=notify$/m, "safe default: owner flips to auto only after rehearsal (live-test finding)");
  assert.match(envExample, /^PDW_UPDATE_CHANNEL=stable$/m);
  assert.match(
    envExample,
    /^PDW_MANIFEST_URL=https:\/\/github\.com\/AngelGarzaDev\/Pi-Durable-Harness\/releases\/latest\/download\/update-manifest\.json$/m,
  );
  assert.match(envExample, /^PDW_REQUIRE_SIGNATURES=1$/m);
  assert.match(envExample, /^PDW_KEEP_BACKUPS=2$/m);
  assert.match(envExample, /^PDW_REQUIRED_BYTES=1073741824$/m, "planner free-space floor is set, not the no-op default");
  const names = [...envExample.matchAll(/^([A-Z_]+)=/gm)].map((m) => m[1]);
  assert.ok(names.length >= 5);
  for (const name of names) {
    // PDW_MANIFEST_URL is consumed by the systemd unit's ExecStart
    // expansion; every other name must be honored by scripts/update.sh.
    const where = name === "PDW_MANIFEST_URL" ? service : updateSh;
    assert.ok(where.includes(name), `${name} must be referenced by its consumer`);
  }
});

test("AU5 README: owner install path, rehearsal, modes, logs", () => {
  assert.match(readme, /Production opt-in is the owner's/);
  assert.match(readme, /systemctl daemon-reload/);
  assert.match(readme, /systemctl enable --now pdw-update\.timer/);
  assert.match(readme, /list-timers pdw-update\.timer/);
  assert.match(readme, /journalctl -u pdw-update\.service/);
  assert.match(readme, /--dry-run/);
  assert.match(readme, /`notify`/);
  assert.match(readme, /update-state\//);
  assert.match(readme, /Exit 4/);
});
