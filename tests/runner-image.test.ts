// Runner image/compose must let bubblewrap create a user namespace for confined chats' bash.
// Verified on TrueNAS 2026-12-05/06 in stages:
// - compose cap_add SYS_ADMIN put SYS_ADMIN in CapBnd (0x200000) but runner processes (uid 3013)
//   had CapEff 0, so bwrap failed with "Creating new namespace failed: Permission denied":
//   cap_add alone cannot reach a non-root bwrap (exec clears the permitted set).
// - A file capability (setcap cap_sys_admin+ep, PR #107) also fails: bwrap refuses a non-setuid
//   binary with effective caps ("Unexpected capabilities but not setuid"), compose's
//   no-new-privileges would block the cap anyway, and exec of the file-cap binary fails with
//   EPERM when SYS_ADMIN is not in the bounding set. Reverted.
// - Docker's default AppArmor profile (docker-default, confirmed via docker inspect + aa-status)
//   blocks namespace creation for container processes. A one-off container with a cap-free bwrap
//   copy + apparmor=unconfined + seccomp=unconfined printed "sandbox-ok".
// So the runner needs apparmor=unconfined (+ seccomp=unconfined, already present) and no SYS_ADMIN
// cap/file-cap. This test pins that wiring. See docs/BUG-BASH-SANDBOX.md.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const dockerfile = readFileSync(join(repoRoot, "Dockerfile"), "utf8");
const compose = readFileSync(join(repoRoot, "compose.yaml"), "utf8");
const prodCompose = readFileSync(join(repoRoot, "deploy/production/compose.yaml"), "utf8");

function runnerBlock(yaml: string): string {
	return yaml.slice(yaml.indexOf("\n  runner:"));
}

test("compose runs the runner with apparmor=unconfined (docker-default blocks bwrap namespaces)", () => {
	for (const [name, yaml] of [["compose.yaml", compose], ["deploy/production/compose.yaml", prodCompose]] as const) {
		const block = runnerBlock(yaml);
		assert.match(block, /"apparmor=unconfined"/, `${name}: runner has apparmor=unconfined`);
		assert.match(block, /"seccomp=unconfined"/, `${name}: runner keeps seccomp=unconfined`);
		assert.match(block, /"no-new-privileges:true"/, `${name}: runner keeps no-new-privileges`);
		assert.doesNotMatch(block, /cap_add:/, `${name}: runner has no cap_add (SYS_ADMIN never becomes effective for non-root bwrap)`);
	}
});

test("Dockerfile does not set a file capability on bwrap (bwrap refuses non-setuid caps)", () => {
	// The word may appear in a comment explaining the reverted approach; what must not appear is an
	// actual setcap invocation (a RUN or && line). Comment lines start with #.
	assert.doesNotMatch(dockerfile, /^\s*(?:RUN|&&).*\bsetcap\b/m, "no setcap invocation in the Dockerfile (reverted PR #107 approach)");
	assert.doesNotMatch(dockerfile, /libcap2-bin/, "libcap2-bin no longer needed at build time");
	assert.match(dockerfile, /bubblewrap/, "bubblewrap is installed for the sandbox");
});

test("Dockerfile runner stage pins adb-mcp + Android SDK build-only (A1)", () => {
	// Pinned versions + checksums (see src/android.ts); a silent upgrade would change the tool surface.
	assert.match(dockerfile, /ARG ADB_MCP_VERSION=0\.25\.0/, "adb-mcp version pinned");
	assert.match(dockerfile, /ARG ADB_MCP_SHA256_AMD64=3103faa0fc5841d726d5590a4c006a38c29767aa83346e27b7160048cb5b2e34/, "adb-mcp amd64 sha pinned");
	assert.match(dockerfile, /ARG ADB_MCP_SHA256_ARM64=22d9e061f558bec9940bfb6a7953c7dff430b2a4db899404da2deedc05d17ef7/, "adb-mcp arm64 sha pinned");
	assert.match(dockerfile, /ARG ANDROID_CMDLINE_TOOLS_VERSION=11076708/, "cmdline-tools pinned");
	assert.match(dockerfile, /ARG ANDROID_CMDLINE_TOOLS_SHA256=2d2d50857e4eb553af5a6dc3ad507a17adf43d115264b1afc116f95c92e5e258/, "cmdline-tools sha pinned");
	assert.match(dockerfile, /ARG ANDROID_BUILD_TOOLS=35\.0\.0/, "build-tools pinned");
	assert.match(dockerfile, /ARG ANDROID_PLATFORM=android-35/, "platform pinned");
	assert.match(dockerfile, /openjdk-17-jdk-headless/, "JDK 17 installed");
	assert.match(dockerfile, /\/usr\/local\/bin\/adb-mcp/, "adb-mcp installed to /usr/local/bin (NODE_RO in sandbox)");
	assert.match(dockerfile, /\/usr\/lib\/android-sdk/, "SDK under /usr/lib/android-sdk (SYSTEM_RO in sandbox)");
	assert.match(dockerfile, /sha256sum -c/, "binaries checksum-verified at build");
	assert.match(dockerfile, /sdkmanager --sdk_root=\/usr\/lib\/android-sdk --install "platform-tools" "build-tools;\$\{ANDROID_BUILD_TOOLS\}" "platforms;\$\{ANDROID_PLATFORM\}"/, "only platform-tools/build-tools/platforms installed (build-only, no emulator/system-images)");
});
