import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (rel: string) => readFileSync(new URL(`../${rel}`, import.meta.url), "utf8");

const upgrading = read("docs/UPGRADING.md");
const autoUpdate = read("docs/AUTO-UPDATE.md");
const readme = read("README.md");

test("Phase 6 UPGRADING runbook documents the short updater instead of manifest fields", () => {
	assert.match(upgrading, /^## Updating with the short updater, rollback, disk pruning$/m);
	assert.ok(upgrading.includes("`scripts/update.sh`"), "runbook names the short updater");
	assert.match(upgrading, /backs up the `app-data` and `workspace` volumes/, "volumes are backed up before anything else");
	assert.match(upgrading, /cosign signature by digest/, "every image is signature-verified by digest");
	assert.match(upgrading, /PDW_REQUIRE_SIGNATURES=0.*waives this on throwaway slots only/s, "the signature waiver is scoped to throwaway slots");
	assert.match(upgrading, /re-tag a\s+previous digest/, "rollback is by re-tagging the previous digest");
	assert.match(upgrading, /prints the previous digests|s|printed by the updater/);
	assert.doesNotMatch(upgrading, /manualActionRequired/, "the manifest fields are gone with the manifest");
	assert.doesNotMatch(upgrading, /minFromVersion/, "no planner fields remain");
});

test("production updates are manual: no soak period, no opt-in step", () => {
	assert.match(upgrading, /^### Updating production \(no soak required\)$/m);
	assert.match(upgrading, /PDW_TAG=stable/);
	assert.match(upgrading, /no soak period and no automatic opt-in/);
	assert.doesNotMatch(upgrading, /Soak the `main` channel|Production opt-in stays/, "the soak/opt-in process is gone");
	assert.match(upgrading, /never production/i);
});

test("rollback drill and disk-prune notes are documented", () => {
	assert.match(upgrading, /Rollback drill \(dev slot only, never production\)/);
	assert.match(upgrading, /Drill A \(refusal before anything recreates\)/);
	assert.match(upgrading, /Drill B \(digest rollback\)/);
	assert.match(upgrading, /tests\/update-sh\.test\.ts/);
	assert.match(upgrading, /^### Disk pruning after updates$/m);
	assert.match(upgrading, /docker image prune -a/);
	assert.match(upgrading, /previous digests/);
	assert.match(upgrading, /\.\/backups\//);
});

test("AUTO-UPDATE describes the short updater and the README points at the runbook", () => {
	assert.doesNotMatch(autoUpdate, /AU6 not yet/);
	assert.match(autoUpdate, /scripts\/update\.sh/, "AUTO-UPDATE documents the short updater");
	assert.match(autoUpdate, /REMOVED 2026-12-10/, "AUTO-UPDATE records the AU5 timer removal");
	assert.match(autoUpdate, /docs\/UPGRADING\.md/, "AUTO-UPDATE points at the runbook");
	assert.match(readme, /rollback drill, disk pruning\) is in \[docs\/UPGRADING\.md\]/);
	assert.doesNotMatch(readme, /release-manifest|compose\.stable\.yaml|compose\.main\.yaml|UPDATE_MODE/, "README no longer teaches the deleted manifest flow");
});
