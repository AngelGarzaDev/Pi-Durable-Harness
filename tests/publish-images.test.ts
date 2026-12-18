// AU2 distribution (docs/AUTO-UPDATE.md, D1 public GHCR + D5 cosign): CI publishes the stack
// images signed/by digest, and the one compose.yaml runs them via PDW_IMAGE_PREFIX/PDW_TAG
// (Phase 6: the registry/main/stable override files are gone; channels are env vars). These are
// static pins — the workflow itself only runs on GitHub (push to main / vX.Y.Z tag), and
// pull/sign verification on a dev slot is the AU2 live check after publish.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const workflow = readFileSync(join(repoRoot, ".github/workflows/publish-images.yml"), "utf8");
const compose = readFileSync(join(repoRoot, "compose.yaml"), "utf8");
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
	for (const service of ["app", "runner", "runner-android", "browser", "egress"]) {
		assert.match(workflow, new RegExp(`service: ${service}\\b`), `matrix includes ${service}`);
		assert.match(workflow, /ghcr\.io\/angelgarzadev\/pi-durable-harness/, "images publish under the public GHCR prefix (D1)");
	}
	assert.equal(count(workflow, "target: app"), 1, "app builds the app stage");
	assert.equal(count(workflow, "target: runner\n"), 1, "runner builds the runner stage");
	assert.equal(count(workflow, "target: runner-android"), 1, "runner-android builds the Phase 5 android variant stage");
	assert.equal(count(workflow, "target: browser"), 1, "browser builds the browser stage");
	assert.equal(count(workflow, "target: egress"), 1, "egress builds the egress stage (Phase 1)");
	assert.doesNotMatch(workflow, /portal/, "no portal image in the publish matrix");
});

test("AU2 workflow stamps AU1 identity, tags semver+preview, attests and signs by digest", () => {
	assert.match(workflow, /PDW_VERSION=\$\{\{ steps\.version\.outputs\.version \}\}/, "built images carry the computed version (AU1)");
	assert.match(workflow, /GIT_SHA=\$\{\{ github\.sha \}\}/, "built images carry the git SHA (AU1)");
	assert.match(workflow, /type=semver,pattern=\{\{version\}\}/, "release tags carry X.Y.Z");
	assert.match(workflow, /type=semver,pattern=\{\{major\}\}\.\{\{minor\}\}/, "release tags carry X.Y");
	assert.match(workflow, /type=raw,value=stable/, "stable channel tag on release tags (PDW_TAG=stable pulls it)");
	assert.match(workflow, /type=raw,value=latest/, "stable channel latest moves only on release tags");
	assert.match(workflow, /type=raw,value=main/, "preview channel main on merges");
	assert.doesNotMatch(workflow, /type=branch,/, "metadata-action has no branch tag type (run 48478260900 died on it)");
	assert.match(workflow, /type=sha,format=short,prefix=sha-/, "preview sha-<short> tags");
	assert.match(workflow, /type=sha,format=short,prefix=sha-,enable=\$\{\{ github\.ref == 'refs\/heads\/main' \|\| github\.event_name == 'workflow_dispatch' \}\}/, "sha tags also on workflow_dispatch (a manual run on a non-main ref must tag something)");
	assert.match(workflow, /type=raw,value=main,enable=\$\{\{ github\.ref == 'refs\/heads\/main' \}\}/, "main tag stays main-only even on manual runs");
	assert.match(workflow, /does not match package\.json version/, "release tag must match the bumped package.json version");
	assert.match(workflow, /platforms: linux\/amd64/, "single-arch amd64 images (the hosts this runs on)");
	assert.match(workflow, /sbom: true/, "SBOM attestation generated");
	assert.match(workflow, /provenance: true/, "provenance attestation generated");
	assert.match(workflow, /cosign sign --yes/, "every image signed (D5)");
	assert.match(workflow, /steps\.build\.outputs\.digest/, "signing targets the immutable digest, not a tag");
	assert.match(workflow, /registry: ghcr\.io/, "logs in to GHCR with the workflow token");
});

test("Phase 6 one compose: every service image is PDW_IMAGE_PREFIX/<svc>:PDW_TAG and runs as the host uid/gid, no socket", () => {
	for (const service of ["app", "runner", "runner-android", "browser", "egress"]) {
		assert.ok(
			compose.includes(`image: ${"${PDW_IMAGE_PREFIX:-pi-durable-web}"}/${service}:${"${PDW_TAG:-local}"}`),
			`${service} image comes from PDW_IMAGE_PREFIX/PDW_TAG (published or local by env)`,
		);
	}
	assert.equal(count(compose, 'user: "${HOST_UID:-1000}:${HOST_GID:-1000}"'), 4, "every built service runs as the host uid/gid (published images bake 1000); runner + runner-android share the x-runner-common anchor, and the profile-only caddy service runs as its image user");
	assert.doesNotMatch(compose, /docker\.sock/, "no Docker socket in the stack (host-side updater only)");
	assert.match(compose, /profiles: \[browser\]/, "browser is behind the browser profile");
	assert.match(compose, /profiles: \[android\]/, "runner-android is behind the android profile");
	assert.match(compose, /profiles: \[https\]/, "caddy is behind the https profile");
});

test("Report 3 bugs 4+5: caddy receives PDW_DOMAIN and the app receives TRUSTED_PROXY_CIDRS", () => {
	const caddyAt = compose.indexOf("\n  caddy:");
	assert.ok(caddyAt > 0, "caddy service exists");
	const caddy = compose.slice(caddyAt);
	assert.match(caddy, /environment:\s+PDW_DOMAIN: "\$\{PDW_DOMAIN:-localhost\}"/, "Caddyfile's {$PDW_DOMAIN} comes from the caddy service environment, defaulting to localhost when unset or empty (bugs 4+C)");
	assert.match(caddy, /"\$\{PDW_PUBLIC_BIND:-0\.0\.0\.0\}:\$\{PDW_HTTP_PORT:-80\}:80"/, "Caddy port 80 follows PDW_PUBLIC_BIND, not APP_BIND (bug B)");
	assert.match(caddy, /"\$\{PDW_PUBLIC_BIND:-0\.0\.0\.0\}:\$\{PDW_HTTPS_PORT:-443\}:443"/, "Caddy port 443 follows PDW_PUBLIC_BIND, not APP_BIND (bug B)");
	assert.doesNotMatch(caddy, /APP_BIND/, "the caddy slice must not use APP_BIND (bug B)");
	assert.match(compose, /TRUSTED_PROXY_CIDRS: "\$\{TRUSTED_PROXY_CIDRS:-[}]"/, "app environment passes TRUSTED_PROXY_CIDRS through (bug 5)");
	assert.match(compose, /APP_BIND=127\.0\.0\.1 is required/, "the https comment states the loopback bind requirement");
	assert.match(compose, /TRUSTED_PROXY_CIDRS must list Caddy's edge-network IP/, "the https comment states the trusted-proxy requirement");
});

test("Phase 6: channel override compose files are gone; env examples carry the channel/project", () => {
	for (const gone of ["compose.registry.yaml", "compose.main.yaml", "compose.stable.yaml", "deploy/production/compose.yaml", "deploy/dockhand/compose.yaml"]) {
		assert.equal(existsSync(join(repoRoot, gone)), false, `${gone} merged into compose.yaml`);
	}
	const prodEnv = readFileSync(join(repoRoot, "deploy/production.env"), "utf8");
	assert.match(prodEnv, /^PDW_PROJECT=pi-durable-prod$/m, "production env names the pi-durable-prod project");
	assert.match(prodEnv, /^APP_PORT=8790$/m, "production env keeps the 8790 host port");
	const dockEnv = readFileSync(join(repoRoot, "deploy/dockhand.env"), "utf8");
	assert.match(dockEnv, /^PDW_IMAGE_PREFIX=ghcr\.io\/angelgarzadev\/pi-durable-harness$/m, "Dockhand pulls published images (no build context)");
	assert.match(dockEnv, /^PDW_TAG=stable$/m, "Dockhand defaults to the stable channel");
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
