// Runner image/compose must let bubblewrap create a user namespace for confined chats' bash.
// Verified on TrueNAS 2026-12-05/06 in stages:
// - compose cap_add SYS_ADMIN put SYS_ADMIN in CapBnd (0x200000) but runner processes (uid 3013)
//   had CapEff 0, so bwrap failed with "Creating new namespace failed: Permission denied":
//   cap_add alone cannot reach a non-root bwrap (exec clears the permitted set).
// - A file capability (setcap cap_sys_admin+ep, PR #107) also fails: bwrap refuses a non-setuid
//   binary with effective caps ("Unexpected capabilities but not setuid"), compose's
//   no-new-privileges would block the cap anyway, and exec of the file-cap binary fails with
//   EPERM when SYS_ADMIN is not in the bounding set. Reverted.
// - 2026-12-11 (TrueNAS prod broken after the Phase 5/6 merge): the shipped seccomp profile
//   copied Docker's default verbatim, including its CAP_SYS_ADMIN-gated mount/clone/unshare entry
//   and its conditional clone entries (clone allowed only without namespace flags). The runner is
//   cap_drop ALL, so Docker never loaded the gated entry: bwrap failed namespace creation, the
//   startup probe cached unavailable, and every bash/file op was refused. Pre-merge prod survived
//   because it used seccomp=unconfined. Reproduced on htpc in a non-privileged cap_drop ALL
//   container: shipped profile and Docker default both fail the probe argv; seccomp=unconfined
//   passes; the fixed profile passes the probe plus node/git inside the sandbox.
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

function runnerBlock(yaml: string): string {
	return yaml.slice(yaml.indexOf("\n  runner:"));
}

test("compose runs the runner with apparmor=unconfined and the shipped seccomp profile (Phase 5)", () => {
	const block = runnerBlock(compose);
	const anchor = compose.slice(compose.indexOf("x-runner-common:"), compose.indexOf("\nservices:"));
	assert.match(block, /<<: \*runner-common/, "runner uses the shared runner anchor (x-runner-common)");
	assert.match(anchor, /"apparmor=unconfined"/, "runner has apparmor=unconfined (docker-default blocks bwrap namespaces)");
	assert.match(anchor, /"seccomp=\$\{PDW_SECCOMP:-deploy\/seccomp-runner\.json\}"/, "runner uses the shipped seccomp profile by default");
	assert.doesNotMatch(anchor, /"seccomp=unconfined"/, "seccomp=unconfined is only the PDW_SECCOMP fallback, not the default");
	assert.match(anchor, /"no-new-privileges:true"/, "runner keeps no-new-privileges");
	assert.doesNotMatch(anchor + block, /cap_add:/, "runner has no cap_add (SYS_ADMIN never becomes effective for non-root bwrap)");
});

test("Phase 5: shipped seccomp profile is Docker's default plus the calls bubblewrap needs", () => {
	const profile = JSON.parse(readFileSync(join(repoRoot, "deploy/seccomp-runner.json"), "utf8")) as { defaultAction?: string; syscalls?: { names?: string[]; action?: string }[] };
	assert.equal(profile.defaultAction, "SCMP_ACT_ERRNO", "profile default-denies");
	const allowed = new Set<string>();
	for (const s of profile.syscalls ?? []) if (s.action === "SCMP_ACT_ALLOW") for (const n of s.names ?? []) allowed.add(n);
	for (const needed of ["unshare", "mount", "umount2", "pivot_root", "setns", "clone", "execve"]) {
		assert.ok(allowed.has(needed), `seccomp profile allows ${needed}`);
	}
});

test("seccomp mount/clone/unshare entry is not caps-gated and clone has no namespace-flag condition (2026-12-11 prod regression)", () => {
	// Docker only loads an entry whose includes.caps names a capability the container actually has.
	// The runner is cap_drop ALL, so a CAP_SYS_ADMIN-gated mount/clone/unshare entry is dead letter:
	// mount returns EPERM and bwrap cannot create namespaces (verified by strace on htpc).
	const profile = JSON.parse(readFileSync(join(repoRoot, "deploy/seccomp-runner.json"), "utf8")) as {
		syscalls?: { names?: string[]; action?: string; args?: unknown[]; includes?: { caps?: string[] }; excludes?: { caps?: string[] } }[];
	};
	const syscalls = profile.syscalls ?? [];
	const mountEntry = syscalls.find((s) => (s.names ?? []).includes("mount") && (s.names ?? []).includes("unshare"));
	assert.ok(mountEntry, "profile has a mount+unshare entry");
	assert.doesNotMatch(JSON.stringify(mountEntry.includes?.caps ?? []), /CAP_SYS_ADMIN/, "mount/clone/unshare entry must not be gated on CAP_SYS_ADMIN (runner is cap_drop ALL)");
	const conditionalClone = syscalls.filter((s) => {
		const n = s.names ?? [];
		return n.length === 1 && n[0] === "clone" && Array.isArray(s.args) && s.args.length > 0;
	});
	assert.equal(conditionalClone.length, 0, "no conditional clone entries (Docker's default allows clone only without namespace flags, which blocks bwrap's user namespace)");
	// clone3 stays ERRNO for containers without CAP_SYS_ADMIN: glibc then falls back to clone(),
	// which the ungated entry allows. Allowing clone3 broke fork in the verified container matrix.
	assert.ok(syscalls.some((s) => s.action === "SCMP_ACT_ERRNO" && (s.names ?? []).includes("clone3")), "clone3 ERRNO fallback entry kept");
});
test("Dockerfile does not set a file capability on bwrap (bwrap refuses non-setuid caps)", () => {
	// The word may appear in a comment explaining the reverted approach; what must not appear is an
	// actual setcap invocation (a RUN or && line). Comment lines start with #.
	assert.doesNotMatch(dockerfile, /^\s*(?:RUN|&&).*\bsetcap\b/m, "no setcap invocation in the Dockerfile (reverted PR #107 approach)");
	assert.doesNotMatch(dockerfile, /libcap2-bin/, "libcap2-bin no longer needed at build time");
	assert.match(dockerfile, /bubblewrap/, "bubblewrap is installed for the sandbox");
});

test("Dockerfile runner-android stage pins adb-mcp + Android SDK build-only (A1)", () => {
	// The pins live in the runner-android variant (Phase 5); the default runner stage stays lean.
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

// AU1 (docs/AUTO-UPDATE.md): every image carries its build identity as OCI labels so the host
// updater (AU3) and `docker image inspect` can tell what is running without a socket or login.
function count(haystack: string, needle: string): number {
	return haystack.split(needle).length - 1;
}

function stageBlock(name: string): string {
	const stages = dockerfile.split(/^FROM /m);
	const stage = stages.find((s) => new RegExp(`\\bAS ${name}\\b`).test(s.split("\n")[0] ?? ""));
	assert.ok(stage, `Dockerfile stage ${name} exists`);
	return stage;
}

test("AU1: app/runner/runner-android/browser/egress stages stamp PDW_VERSION/GIT_SHA args, OCI labels and ENV", () => {
	for (const [stage, title] of [["app", "pi-durable-web-app"], ["runner", "pi-durable-web-runner"], ["runner-android", "pi-durable-web-runner-android"], ["browser", "pi-durable-web-browser"], ["egress", "pi-durable-web-egress"]] as const) {
		const block = stageBlock(stage);
		assert.match(block, /^ARG PDW_VERSION=dev$/m, `${stage}: PDW_VERSION arg defaults to dev`);
		assert.match(block, /^ARG GIT_SHA=unknown$/m, `${stage}: GIT_SHA arg defaults to unknown`);
		assert.match(block, new RegExp(`org\\.opencontainers\\.image\\.title="${title}"`), `${stage}: OCI title label`);
		assert.match(block, /org\.opencontainers\.image\.version="\$\{PDW_VERSION\}"/, `${stage}: OCI version label from PDW_VERSION`);
		assert.match(block, /org\.opencontainers\.image\.revision="\$\{GIT_SHA\}"/, `${stage}: OCI revision label from GIT_SHA`);
		assert.match(block, /^ENV PDW_VERSION=\$\{PDW_VERSION\} GIT_SHA=\$\{GIT_SHA\}$/m, `${stage}: ENV carries the stamped identity into the container`);
	}
});

test("AU1: every compose build passes PDW_VERSION/GIT_SHA build args", () => {
	// compose.yaml builds five services (app/runner/runner-android/browser/egress) in the one file (Phase 6).
	assert.equal(count(compose, 'PDW_VERSION: "${PDW_VERSION:-dev}"'), 5, "compose.yaml: all 5 services pass PDW_VERSION");
	assert.equal(count(compose, 'GIT_SHA: "${GIT_SHA:-unknown}"'), 5, "compose.yaml: all 5 services pass GIT_SHA");
});

test("Phase 5: default runner stage has no JDK/Android/REA installs; the android stage has them", () => {
	const base = stageBlock("runner");
	assert.doesNotMatch(base, /^\s*(?:RUN|&&).*\b(openjdk|adb-mcp|rea-agents)\b/m, "default runner stage installs no JDK, Android SDK, REA or adb-mcp");
	assert.match(base, /^\s*(?:RUN|&&).*bubblewrap/m, "default runner stage installs bubblewrap");
	const android = stageBlock("runner-android");
	assert.match(android, /openjdk-17-jdk-headless/, "runner-android adds JDK 17");
	assert.match(android, /rea-agents@/, "runner-android adds REA");
	assert.match(android, /adb-mcp/, "runner-android adds adb-mcp");
});

test("browser stage drops build-time curl/unzip after the Chrome download (no runtime use)", () => {
	const browser = stageBlock("browser");
	assert.match(browser, /apt-get remove -y curl unzip/, "curl/unzip removed after build-time downloads");
	assert.match(browser, /apt-get autoremove -y/, "orphaned deps autoremoved");
	assert.match(browser, /libnss3/, "Chrome runtime libs stay");
});
