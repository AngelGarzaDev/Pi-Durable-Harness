// Owner request 2026-12-10: systemd updating removed. Updates are manual —
// pull the published :stable/:main images and recreate, or hand-run
// scripts/update.sh. No timer units ship; docs must not tell operators to
// install/enable systemd units, poll journalctl, or run systemctl.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel: string) => readFileSync(join(repoRoot, rel), "utf8");

test("deploy/systemd units are gone", () => {
	assert.equal(existsSync(join(repoRoot, "deploy/systemd")), false);
	for (const doc of ["README.md", "docs/UPGRADING.md", "docs/AUTO-UPDATE.md", "scripts/update.sh"]) {
		assert.ok(!read(doc).includes("systemctl"), `${doc} must not mention systemctl`);
		assert.ok(!read(doc).includes("pdw-update.timer"), `${doc} must not mention pdw-update.timer`);
		assert.ok(!read(doc).includes("pdw-update-dev"), `${doc} must not mention renamed dev units`);
	}
	assert.ok(!read("docs/UPGRADING.md").includes("journalctl"), "UPGRADING must not send operators to journalctl");
});

test("manual update paths are documented instead (Phase 6 one compose + short updater)", () => {
	assert.ok(read("README.md").includes("scripts/update.sh"), "README documents the hand-run updater");
	assert.ok(read("README.md").includes("PDW_TAG=stable"), "README documents pulling published images by tag");
	assert.ok(read("docs/UPGRADING.md").includes("scripts/update.sh"), "UPGRADING documents hand-running the updater");
	assert.ok(read("docs/AUTO-UPDATE.md").includes("REMOVED 2026-12-10"), "AUTO-UPDATE records AU5 removal");
	assert.ok(read("scripts/update.sh").includes("cosign verify"), "update.sh verifies signatures by digest");
	assert.ok(!read("scripts/update.sh").includes("--manifest"), "update.sh no longer takes a manifest (Phase 6)");
});
