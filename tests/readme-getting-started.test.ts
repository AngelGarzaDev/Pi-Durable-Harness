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

test("Getting started + Updating document the seccomp/bwrap sandbox (2026-12-11 prod fix)", () => {
	assert.ok(readme.includes("docker compose --profile browser up -d --build"), "quick start enables the browser profile (browser is profile-gated in the one compose)");
	assert.ok(readme.includes("PDW_SECCOMP=unconfined"), "the documented seccomp fallback is named");
	assert.ok(readme.includes("sandbox (bwrap) is not available in the runner"), "the exact prod symptom is named so operators can find the fix");
	assert.ok(readme.includes("healthz` only proves the app (and runner process) is up"), "Updating warns that healthz passes while the sandbox probe has failed");
	assert.ok(readme.includes("the profile is a **host file**, not part of any image"), "Updating warns that pulling images alone does not update the seccomp profile");
	assert.ok(readme.includes("recreate only the runner"), "the immediate unblock is recreate-runner-only");
	assert.doesNotMatch(readme, /runner adds\s+`seccomp=unconfined` and `apparmor=unconfined`/, "stale Architecture wording (seccomp=unconfined as the default) is gone");
});
