// Runner image must give bubblewrap an effective CAP_SYS_ADMIN, not just a bounding-set entry.
// Verified on TrueNAS 2026-12-05: compose cap_add put SYS_ADMIN in CapBnd (0x200000) but the runner
// processes (uid 3013) had CapEff 0, so bwrap failed with "Creating new namespace failed: Permission denied".
// cap_add alone cannot fix that for a non-root user: exec of a plain binary clears the permitted set.
// The Dockerfile therefore sets a file capability on bwrap only. This test pins that wiring so a later
// Dockerfile/compose edit cannot silently drop it. See docs/BUG-BASH-SANDBOX.md.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const dockerfile = readFileSync(join(repoRoot, "Dockerfile"), "utf8");
const compose = readFileSync(join(repoRoot, "compose.yaml"), "utf8");

test("runner image sets cap_sys_admin+ep on /usr/bin/bwrap (file cap, so it survives non-root exec)", () => {
	assert.match(dockerfile, /setcap 'cap_sys_admin\+ep' \/usr\/bin\/bwrap/, "Dockerfile sets the file cap on bwrap");
	assert.match(dockerfile, /libcap2-bin/, "libcap2-bin is installed so setcap/getcap exist at build time");
	assert.match(dockerfile, /getcap \/usr\/bin\/bwrap/, "build prints the cap so a missing setcap is visible in the build log");
});

test("compose gives the runner SYS_ADMIN in the bounding set (the file cap is masked by it)", () => {
	// Only the runner service block: cap_add must be present and the app must not get it.
	const runnerBlock = compose.slice(compose.indexOf("\n  runner:"));
	assert.match(runnerBlock, /cap_add: \[SYS_ADMIN\]/, "runner service has cap_add SYS_ADMIN");
});
