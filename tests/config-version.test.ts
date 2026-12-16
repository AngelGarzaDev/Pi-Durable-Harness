// AU1 version identity: the app reports the version/sha stamped into its image at build time
// (PDW_VERSION/GIT_SHA build args -> ENV, see Dockerfile + tests/runner-image.test.ts) through
// loadConfig, and src/server.ts settingsPayload exposes them. Unstamped local/source runs fall
// back to "dev"/"unknown"; whitespace-bearing values are misconfigurations, not data.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig } from "../src/lib/config.ts";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

test("loadConfig defaults version/gitSha to dev/unknown when unset", () => {
	const config = loadConfig({});
	assert.equal(config.version, "dev");
	assert.equal(config.gitSha, "unknown");
});

test("loadConfig takes PDW_VERSION/GIT_SHA and trims surrounding whitespace", () => {
	const config = loadConfig({ PDW_VERSION: "  v1.2.3  ", GIT_SHA: "\t54d557a\n" });
	assert.equal(config.version, "v1.2.3");
	assert.equal(config.gitSha, "54d557a");
});

test("loadConfig falls back when version/gitSha are empty or contain whitespace", () => {
	for (const bad of ["", "   ", "v1 2", "a b", "x\ty"]) {
		const config = loadConfig({ PDW_VERSION: bad, GIT_SHA: bad });
		assert.equal(config.version, "dev", `version fallback for ${JSON.stringify(bad)}`);
		assert.equal(config.gitSha, "unknown", `gitSha fallback for ${JSON.stringify(bad)}`);
	}
});

test("settings payload carries version and gitSha from config (src/server.ts wiring)", () => {
	const server = readFileSync(join(repoRoot, "src/server.ts"), "utf8");
	assert.match(server, /version:\s*config\.version/, "settingsPayload exposes config.version");
	assert.match(server, /gitSha:\s*config\.gitSha/, "settingsPayload exposes config.gitSha");
});
