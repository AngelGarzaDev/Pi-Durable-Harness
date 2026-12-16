// README Getting started + Updating audit (2026-12-10, agent_c): setup-secrets.sh
// requires an Anthropic sk-ant- key when secrets/anthropic_api_key is missing and
// rewrites .env with only HOST_UID/HOST_GID, so the Docker quickstart must say
// APP_BIND is added after setup creates .env. A loopback APP_BIND keeps 127.0.0.1
// for the health check and browser; a specific LAN APP_BIND uses that address for
// both. The published-images update path needs the same backup/preflight/health
// discipline as the local-build path.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const readme = readFileSync(join(repoRoot, "README.md"), "utf8").replace(/\s+/g, " ");

test("Requirements matches what setup-secrets.sh actually asks for", () => {
	assert.ok(readme.includes("must start with `sk-ant-`"), "setup requires an sk-ant- Anthropic key");
	assert.ok(
		readme.includes("Optional OpenAI and Meta keys can be added later in **Settings → Provider keys**"),
		"OpenAI/Meta are later additions, not an alternative to the setup prompt",
	);
	assert.doesNotMatch(readme, /or any one of Anthropic \/ OpenAI \/ Meta entered later/, "stale either/or wording is gone");
});

test("APP_BIND is added after setup creates .env; loopback stays 127.0.0.1", () => {
	assert.ok(
		readme.includes("add `APP_BIND=127.0.0.1` to `.env` *after* `setup-secrets.sh` has created it"),
		"APP_BIND goes in after setup-secrets.sh writes .env",
	);
	assert.doesNotMatch(readme, /use that address instead of `127\.0\.0\.1` in the health/, "garbled loopback health-check sentence is gone");
	assert.ok(
		readme.includes("use `http://<that-address>:8787` for both the health check and the browser"),
		"a specific LAN APP_BIND uses that address for health check and browser",
	);
});

test("Updating health checks say when to use the APP_BIND address", () => {
	assert.ok(
		readme.includes("if APP_BIND is one specific LAN address, use that address instead of 127.0.0.1"),
		"local-build update health check covers a specific-LAN bind",
	);
	assert.doesNotMatch(readme, /use your APP_BIND address if it is not loopback/, "stale health-check parenthetical is gone");
	assert.ok(readme.includes("After `up`, verify with `curl -s http://127.0.0.1:8787/healthz`"), "published-image update ends with a health check");
});

test("Published images still need the checkout, backup, preflight, and a rollback path", () => {
	assert.match(readme, /channel is the `PDW_TAG` env var, not a filename/, "one compose file: the channel is an env var, not a filename");
	assert.match(readme, /Take the volume backup above\s+and run `scripts\/preflight\.sh` before you pull/, "backup + preflight before a channel switch");
	assert.match(readme, /To roll back a\s+published-image deploy, re-tag the previous digest/, "published deploys have a documented rollback");
});

// Owner 2026-12-11: "the getting started section … is not working for me". A literal
// follow-through of the Quick start failed three ways the seccomp pins above missed:
// (1) `up -d` returns before the app listens, so the immediate health curl prints nothing;
// (2) the Quick start ended at healthz, but the runner/compose healthchecks only prove the
// processes are up — the startup bwrap probe can have failed (runner/server.ts logs
// "bubblewrap sandbox unavailable") while healthz prints ok;
// (3) three master_key sentences still promised a plaintext/no-store fallback that
// src/secrets/secret-store.ts readMasterKey removed (mandatory fail-closed, PR #313).
test("Quick start waits for healthy, verifies the bwrap probe, and master_key is mandatory everywhere", () => {
	assert.ok(readme.includes("docker compose --profile browser up -d --build --wait --wait-timeout 300"), "quick start/update wait for healthy instead of racing the health curl");
	assert.ok(readme.includes("Verify the sandbox, not just health."), "quick start verifies the sandbox probe, not only healthz");
	assert.ok(readme.includes('grep "bubblewrap sandbox unavailable"'), "the exact runner probe-failure log line is the documented check");
	assert.ok(readme.includes("the app refuses to start"), "master_key is documented as mandatory fail-closed");
	assert.ok(readme.includes("Run this export block in BOTH terminals"), "non-Docker mode says the env exports are needed in both terminals");
	assert.doesNotMatch(readme, /store is off/, "stale 'store is off without master_key' wording is gone");
	assert.doesNotMatch(readme, /without it the app still runs/, "stale 'app still runs without master_key' wording is gone");
	assert.doesNotMatch(readme, /fall back to the plaintext store/, "stale plaintext-fallback wording is gone");
	const setupScript = readFileSync(join(repoRoot, "scripts/setup-secrets.sh"), "utf8");
	assert.ok(setupScript.includes("Next: docker compose --profile browser up -d --build --wait"), "setup-secrets.sh next step matches the quick start (browser profile + wait)");
});

test("README rework 2026-12-16: HTTPS conditions, profile-aware published images, derived backup volumes", () => {
	assert.ok(readme.includes("TRUSTED_PROXY_CIDRS"), "HTTPS section names TRUSTED_PROXY_CIDRS (TRUST_PROXY=1 alone trusts nothing)" );
	assert.ok(readme.includes("the app port must stay on loopback"), "https profile requires loopback APP_BIND so Caddy cannot be bypassed");
	assert.ok(readme.includes("--profile browser pull"), "published-image pull enables the browser profile");
	assert.ok(readme.includes("--no-build --wait --wait-timeout 300"), "published-image up waits for healthy instead of racing the health curl");
	assert.ok(readme.includes("${PDW_PROJECT:-pi-durable-web}_${v}"), "backup volume names derive from PDW_PROJECT, not a hardcoded project");
	assert.ok(readme.includes("**non-empty** secret file is never overwritten"), "setup-secrets wording matches the [ -s ] guards (empty files are recreated)");
	assert.ok(readme.includes("`acp_retrieve`"), "fold-context tool list includes acp_retrieve");
	assert.ok(readme.includes("chat's own model"), "answer review default is the chat's own model, not necessarily a second model");
	assert.doesNotMatch(readme, /are \*\*not\*\* rechecked by that filter/, "stale browser-redirect claim is gone (redirects pass the egress proxy filter)");
	assert.ok(readme.includes("Caddy is the exception"), "container hardening sentence is qualified for the caddy service");
	assert.ok(readme.includes("runner-android"), "architecture table covers the android-profile runner");
});

test("Getting started + Updating document the seccomp/bwrap sandbox (2026-12-11 prod fix)", () => {
	assert.ok(readme.includes("docker compose --profile browser up -d --build"), "quick start enables the browser profile (browser is profile-gated in the one compose)");
	assert.ok(readme.includes("PDW_SECCOMP=unconfined"), "the documented seccomp fallback is named");
	assert.ok(readme.includes("sandbox (bwrap) is not available in the runner"), "the exact prod symptom is named so operators can find the fix");
	assert.ok(readme.includes("healthz` only proves the app (and runner process) is up"), "Updating warns that healthz passes while the sandbox probe has failed");
	assert.ok(readme.includes("the profile is a **host file**, not part of any image"), "Updating warns that pulling images alone does not update the seccomp profile");
	assert.ok(readme.includes("recreate only the runner"), "the immediate unblock is recreate-runner-only");
	assert.doesNotMatch(readme, /runner adds\s+`seccomp=unconfined` and `apparmor=unconfined`/, "stale Architecture wording (seccomp=unconfined as the default) is gone");
});
