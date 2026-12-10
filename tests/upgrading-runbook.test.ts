import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (rel: string) => readFileSync(new URL(`../${rel}`, import.meta.url), "utf8");

const upgrading = read("docs/UPGRADING.md");
const autoUpdate = read("docs/AUTO-UPDATE.md");
const readme = read("README.md");

test("AU6 UPGRADING runbook carries every manifest field with its operator action", () => {
  assert.match(upgrading, /^## Auto-update releases: manifest fields, rollback drill, disk pruning$/m);
  // "images" (not "digests"): the manifest field is images.{svc}.{repository,digest};
  // the old pin encoded the wrong schema the live test found in UPGRADING.md.
  for (const field of ["version", "channel", "images", "dataVersion", "minFromVersion", "manualActionRequired", "composeDiffNotes"]) {
    assert.ok(upgrading.includes(`\`${field}\``), `UPGRADING must document manifest field ${field}`);
  }
  // The three fields a release author must set deliberately (PLAN AU6).
  assert.match(upgrading, /manualActionRequired.*Never auto-applies/s);
  assert.match(upgrading, /dataVersion.*restores the pre-update backup/s);
  assert.match(upgrading, /minFromVersion.*planner refuses/s);
  assert.match(upgrading, /PDW_REQUIRE_SIGNATURES=1/);
});

test("AU6 soak checklist: main channel on a dev slot before any production opt-in", () => {
  assert.match(upgrading, /^### Soak the `main` channel on a dev slot before production opt-in$/m);
  assert.match(upgrading, /PDW_UPDATE_CHANNEL=main/);
  assert.match(upgrading, /PDW_UPDATE_CHANNEL=stable/);
  assert.match(upgrading, /Production opt-in stays the owner's call/);
  assert.match(upgrading, /never\s*\n?\s*production/i);
});

test("AU6 rollback drill and disk-prune notes are documented", () => {
  assert.match(upgrading, /Rollback drill \(dev slot only, never production\)/);
  assert.match(upgrading, /Drill A \(refusal before anything stops\)/);
  assert.match(upgrading, /Drill B \(health-gate rollback\)/);
  assert.match(upgrading, /tests\/update-sh\.test\.ts/);
  assert.match(upgrading, /^### Disk pruning after updates$/m);
  assert.match(upgrading, /docker image prune -a/);
  assert.match(upgrading, /previous\.json/);
  assert.match(upgrading, /PDW_KEEP_BACKUPS/);
});

test("AU6 AUTO-UPDATE status and README Updating point at the runbook", () => {
  assert.doesNotMatch(autoUpdate, /AU6 not yet/);
  assert.match(autoUpdate, /AU6 \(runbook in docs\/UPGRADING\.md/);
  assert.match(readme, /rollback drill, disk\s*\n?pruning, and the `main`-channel soak checklist — is in \[docs\/UPGRADING\.md\]/);
});
