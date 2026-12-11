// AU2 distribution (docs/AUTO-UPDATE.md, D1 public GHCR + D5 cosign): CI publishes the four
// stack images signed/by digest, and compose.registry.yaml can run them without any local
// build. These are static pins — the workflow itself only runs on GitHub (push to main /
// vX.Y.Z tag), and pull/sign verification on a dev slot is the AU2 live check after publish.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const workflow = readFileSync(join(repoRoot, ".github/workflows/publish-images.yml"), "utf8");
const registryCompose = readFileSync(join(repoRoot, "compose.registry.yaml"), "utf8");
const bumpScript = join(repoRoot, "scripts/bump-version.mjs");

function count(haystack: string, needle: string): number {
	return haystack.split(needle).length - 1;
}

test("AU2 workflow triggers on main and vX.Y.Z tags, with GHCR + OIDC permissions", () => {
	assert.match(workflow, /branches: \[main\]/, "publishes preview images on merge to main");
	assert.match(workflow, /tags: \["v\*.*.*"\]/, "publishes release images on vX.Y.Z tags");
	assert.match(workflow, /^  workflow_dispatch:$/m, "manual runs allowed for drills");
	assert.match(workflow, /packages: write/, "GITHUB_TOKEN may push to GHCR");
	assert.match(workflow, /id-token: write/, "keyless cosign signing via GitHub OIDC");
});

test("AU2 workflow builds all five images from the right contexts/targets", () => {
	for (const service of ["app", "runner", "browser", "portal", "egress"]) {
		assert.match(workflow, new RegExp(`service: ${service}\\b`), `matrix includes ${service}`);
		assert.match(workflow, /ghcr\.io\/angelgarzadev\/pi-durable-harness/, "images publish under the public GHCR prefix (D1)");
	}
	assert.equal(count(workflow, "target: app"), 1, "app builds the app stage");
	assert.equal(count(workflow, "target: runner"), 1, "runner builds the runner stage");
	assert.equal(count(workflow, "target: browser"), 1, "browser builds the browser stage");
	assert.equal(count(workflow, "target: egress"), 1, "egress builds the egress stage (Phase 1)");
	assert.match(workflow, /context: \.\/deploy\/portal/, "portal builds from deploy/portal");
	assert.match(workflow, /file: \.\/deploy\/portal\/Dockerfile/, "portal uses its own Dockerfile");
});

test("AU2 workflow stamps AU1 identity, tags semver+preview, attests and signs by digest", () => {
	assert.match(workflow, /PDW_VERSION=\$\{\{ steps\.version\.outputs\.version \}\}/, "built images carry the computed version (AU1)");
	assert.match(workflow, /GIT_SHA=\$\{\{ github\.sha \}\}/, "built images carry the git SHA (AU1)");
	assert.match(workflow, /type=semver,pattern=\{\{version\}\}/, "release tags carry X.Y.Z");
	assert.match(workflow, /type=semver,pattern=\{\{major\}\}\.\{\{minor\}\}/, "release tags carry X.Y");
	assert.match(workflow, /type=raw,value=stable/, "stable channel tag on release tags (compose.stable.yaml pulls it)");
	assert.match(workflow, /type=raw,value=latest/, "stable channel latest moves only on release tags");
	assert.match(workflow, /type=raw,value=main/, "preview channel main on merges");
	assert.doesNotMatch(workflow, /type=branch,/, "metadata-action has no branch tag type (run 48478260900 died on it)");
	assert.match(workflow, /type=sha,format=short,prefix=sha-/, "preview sha-<short> tags");
	assert.match(workflow, /does not match package\.json version/, "release tag must match the bumped package.json version");
	assert.match(workflow, /platforms: linux\/amd64/, "single-arch amd64 images (the hosts this runs on)");
	assert.match(workflow, /sbom: true/, "SBOM attestation generated");
	assert.match(workflow, /provenance: true/, "provenance attestation generated");
	assert.match(workflow, /cosign sign --yes/, "every image signed (D5)");
	assert.match(workflow, /steps\.build\.outputs\.digest/, "signing targets the immutable digest, not a tag");
	assert.match(workflow, /registry: ghcr\.io/, "logs in to GHCR with the workflow token");
});

test("AU2 registry compose override swaps all five images and sets the host user, no socket", () => {
	for (const service of ["app", "portal", "runner", "browser", "egress"]) {
		assert.ok(
			registryCompose.includes(`ghcr.io/angelgarzadev/pi-durable-harness/${service}:${"${PDW_VERSION:-latest}"}`),
			`${service} runs the GHCR image tagged by the shared PDW_VERSION`,
		);
	}
	assert.equal(count(registryCompose, 'user: "${HOST_UID:-1000}:${HOST_GID:-1000}"'), 5, "every service runs as the host uid/gid (published images bake 1000)");
	assert.match(registryCompose, /--no-build/, "documented pull path never builds locally");
	assert.match(registryCompose, /digest/, "AU3 updater pins the applied set by digest");
	assert.doesNotMatch(registryCompose, /docker\.sock/, "no Docker socket in the stack (host-side updater only)");
	assert.doesNotMatch(registryCompose, /build:/, "registry override carries no build sections of its own");
});

test("channel compose files pin literal main/stable tags for all five images, no env needed", () => {
	for (const [file, tag] of [["compose.stable.yaml", "stable"], ["compose.main.yaml", "main"]] as const) {
		const channelCompose = readFileSync(join(repoRoot, file), "utf8");
		for (const service of ["app", "portal", "runner", "browser", "egress"]) {
			assert.ok(
				channelCompose.includes(`ghcr.io/angelgarzadev/pi-durable-harness/${service}:${tag}`),
				`${file}: ${service} runs the literal :${tag} image (choose the channel by filename, not .env)`,
			);
		}
		assert.equal(count(channelCompose, 'user: "${HOST_UID:-1000}:${HOST_GID:-1000}"'), 5, `${file}: every service runs as the host uid/gid defaults (no .env needed)`);
		assert.doesNotMatch(channelCompose, /\$\{PDW_VERSION/, `${file}: tag is literal, never interpolated from the environment`);
		assert.match(channelCompose, /--no-build/, `${file}: documented pull path never builds locally`);
		assert.doesNotMatch(channelCompose, /docker\.sock/, `${file}: no Docker socket in the stack`);
		assert.doesNotMatch(channelCompose, /^\s+build:/m, `${file}: channel override carries no build sections of its own`);
	}
});

function runBump(cwd: string, ...args: string[]) {
	return spawnSync(process.execPath, [bumpScript, ...args], { cwd, encoding: "utf8" });
}

function scratchPkg(): string {
	const dir = mkdtempSync(join(tmpdir(), "pdw-bump-"));
	writeFileSync(join(dir, "package.json"), `${JSON.stringify({ name: "x", version: "1.0.0" }, null, 2)}\n`);
	return dir;
}

test("bump-version bumps package.json to a greater semver and prints the tag", () => {
	const dir = scratchPkg();
	const ok = runBump(dir, "v1.3.0");
	assert.equal(ok.status, 0, ok.stderr);
	assert.equal(ok.stdout.trim(), "v1.3.0");
	assert.equal(JSON.parse(readFileSync(join(dir, "package.json"), "utf8")).version, "1.3.0");

	const bare = runBump(dir, "1.3.1");
	assert.equal(bare.status, 0, bare.stderr);
	assert.equal(JSON.parse(readFileSync(join(dir, "package.json"), "utf8")).version, "1.3.1");
});

test("bump-version refuses malformed, equal and downgrade versions without touching the file", () => {
	const dir = scratchPkg();
	const before = readFileSync(join(dir, "package.json"), "utf8");
	for (const bad of ["1.2", "v1.2.3.4", "latest", "1.0.0", "0.9.9"]) {
		const res = runBump(dir, bad);
		assert.notEqual(res.status, 0, `${bad} is refused`);
		assert.equal(readFileSync(join(dir, "package.json"), "utf8"), before, `${bad} leaves package.json unchanged`);
	}
	assert.notEqual(runBump(dir).status, 0, "missing version argument is refused");
});
