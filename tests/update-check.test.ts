// AU4 notify surface (docs/AUTO-UPDATE.md, D3/D4): the app polls the release manifest read-only,
// caches the last good result in DATA_DIR, and Settings shows current-vs-available. Nothing is ever
// applied from here — applying is the host-side updater (scripts/update.sh, AU3; timer AU5).
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig } from "../src/config.ts";
import { DEFAULT_UPDATE_POLL_MS, UpdateChecker, defaultManifestUrl, parseUpdateChannel, parseUpdateMode, type UpdateCheckerOptions } from "../src/update-check.ts";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const FIXED_NOW = () => new Date("2026-12-10T00:00:00.000Z");

function tmpCache(): string {
	return join(mkdtempSync(join(tmpdir(), "pdw-update-check-")), "update-check.json");
}

function jsonFetch(manifest: unknown, calls?: { n: number }): typeof fetch {
	return (async () => {
		if (calls) calls.n++;
		return { ok: true, status: 200, json: async () => manifest } as Response;
	}) as unknown as typeof fetch;
}

const failingFetch = (async () => {
	throw new Error("offline");
}) as unknown as typeof fetch;

function checker(overrides: Partial<UpdateCheckerOptions> = {}): UpdateChecker {
	return new UpdateChecker({
		mode: "notify",
		channel: "stable",
		currentVersion: "1.0.0",
		cachePath: tmpCache(),
		fetchFn: jsonFetch({ version: "1.2.0", channel: "stable" }),
		now: FIXED_NOW,
		...overrides,
	});
}

test("newer manifest => available, derived release URL, cache written", async () => {
	const cachePath = tmpCache();
	const c = checker({ cachePath });
	const status = await c.refresh();
	assert.equal(status.state, "available");
	assert.equal(status.availableVersion, "1.2.0");
	assert.equal(status.releaseUrl, "https://github.com/AngelGarzaDev/Pi-Durable-Harness/releases/tag/v1.2.0");
	assert.equal(status.checkedAt, "2026-12-10T00:00:00.000Z");
	assert.equal(status.lastError, null);
	assert.ok(existsSync(cachePath), "cache file written");
	const cached = JSON.parse(readFileSync(cachePath, "utf8")) as Record<string, unknown>;
	assert.equal(cached.availableVersion, "1.2.0");
});

test("explicit http releaseUrl in the manifest wins over the derived one", async () => {
	const c = checker({ fetchFn: jsonFetch({ version: "1.2.0", channel: "stable", releaseUrl: "https://example.com/rel" }) });
	const status = await c.refresh();
	assert.equal(status.releaseUrl, "https://example.com/rel");
});

test("equal or older manifest => current", async () => {
	for (const version of ["1.0.0", "0.9.9"]) {
		const c = checker({ fetchFn: jsonFetch({ version, channel: "stable" }) });
		const status = await c.refresh();
		assert.equal(status.state, "current", `manifest ${version}`);
		assert.equal(status.availableVersion, version);
	}
});

test("offline with no cache => unknown, no throw, lastError kept", async () => {
	const c = checker({ fetchFn: failingFetch });
	const status = await c.refresh();
	assert.equal(status.state, "unknown");
	assert.equal(status.availableVersion, null);
	assert.equal(status.checkedAt, null);
	assert.match(status.lastError ?? "", /offline/);
});

test("offline after a success keeps the last good status", async () => {
	let fail = false;
	const fetchFn = (async () => {
		if (fail) throw new Error("offline");
		return { ok: true, status: 200, json: async () => ({ version: "1.2.0", channel: "stable" }) } as Response;
	}) as unknown as typeof fetch;
	const c = checker({ fetchFn });
	const good = await c.refresh();
	assert.equal(good.state, "available");
	fail = true;
	const after = await c.refresh();
	assert.equal(after.state, "available");
	assert.equal(after.availableVersion, "1.2.0");
	assert.equal(after.checkedAt, good.checkedAt);
	assert.match(after.lastError ?? "", /offline/);
});

test("malformed manifests and channel mismatches are ignored", async () => {
	for (const manifest of [{}, { version: "bad version" }, { version: "2.0.0", channel: "main" }, { version: 42 }, ["nope"]]) {
		const c = checker({ fetchFn: jsonFetch(manifest) });
		const status = await c.refresh();
		assert.equal(status.state, "unknown", JSON.stringify(manifest));
		assert.equal(status.availableVersion, null, JSON.stringify(manifest));
		assert.ok(status.lastError, JSON.stringify(manifest));
	}
});

test("mode off never fetches, even on start/refresh", async () => {
	const calls = { n: 0 };
	const c = checker({ mode: "off", fetchFn: jsonFetch({ version: "9.9.9", channel: "stable" }, calls) });
	c.start();
	const status = await c.refresh();
	c.stop();
	assert.equal(calls.n, 0);
	assert.equal(status.state, "off");
	assert.equal(status.availableVersion, null);
	assert.equal(status.lastError, null);
});

test("manualActionRequired is propagated", async () => {
	const c = checker({ fetchFn: jsonFetch({ version: "1.2.0", channel: "stable", manualActionRequired: true }) });
	const status = await c.refresh();
	assert.equal(status.state, "available");
	assert.equal(status.manualActionRequired, true);
});

test("main channel compares by gitSha: different sha => available, same sha => current (live-test S6)", async () => {
	const shaA = "1111111" + "a".repeat(33);
	const shaB = "2222222" + "b".repeat(33);
	const newer = checker({
		channel: "main",
		currentVersion: "main-1111111",
		currentGitSha: shaA,
		fetchFn: jsonFetch({ version: "main-2222222", channel: "main", gitSha: shaB }),
	});
	const avail = await newer.refresh();
	assert.equal(avail.state, "available");
	assert.equal(avail.availableVersion, "main-2222222");

	const same = checker({
		channel: "main",
		currentVersion: "main-1111111",
		currentGitSha: shaA,
		fetchFn: jsonFetch({ version: "main-9999999", channel: "main", gitSha: shaA }),
	});
	assert.equal((await same.refresh()).state, "current");
});

test("main channel without usable SHAs stays unknown", async () => {
	const c = checker({
		channel: "main",
		currentVersion: "main-1111111",
		fetchFn: jsonFetch({ version: "main-2222222", channel: "main" }),
	});
	const status = await c.refresh();
	assert.equal(status.state, "unknown");
	assert.equal(status.availableVersion, "main-2222222");
});

test("manifest without a channel is rejected (live-test finding)", async () => {
	const c = checker({ fetchFn: jsonFetch({ version: "1.2.0" }) });
	const status = await c.refresh();
	assert.equal(status.state, "unknown");
	assert.equal(status.availableVersion, null);
	assert.match(status.lastError ?? "", /channel/);
});

test("string manualActionRequired propagates like the planner's truthy check", async () => {
	const c = checker({ fetchFn: jsonFetch({ version: "1.2.0", channel: "stable", manualActionRequired: "rotate the app token first" }) });
	const status = await c.refresh();
	assert.equal(status.manualActionRequired, true);
});

test("cache preload: a previous run's last-good shows without fetching", () => {
	const cachePath = tmpCache();
	writeFileSync(cachePath, JSON.stringify({ availableVersion: "2.0.0", releaseUrl: "https://example.com/r", manualActionRequired: true, checkedAt: "2026-01-01T00:00:00.000Z" }) + "\n");
	const c = checker({ cachePath, fetchFn: failingFetch });
	const status = c.getStatus();
	assert.equal(status.state, "available");
	assert.equal(status.availableVersion, "2.0.0");
	assert.equal(status.releaseUrl, "https://example.com/r");
	assert.equal(status.manualActionRequired, true);
	assert.equal(status.checkedAt, "2026-01-01T00:00:00.000Z");
});

test("non-semver current version => unknown, but the seen version is still recorded", async () => {
	const c = checker({ currentVersion: "dev" });
	const status = await c.refresh();
	assert.equal(status.state, "unknown");
	assert.equal(status.availableVersion, "1.2.0");
});

test("parse helpers and channel default URLs", () => {
	assert.equal(parseUpdateMode(undefined), "off");
	assert.equal(parseUpdateMode(" notify "), "notify");
	assert.equal(parseUpdateMode("auto"), "auto");
	assert.equal(parseUpdateMode("bogus"), "off");
	assert.equal(parseUpdateChannel(undefined), "stable");
	assert.equal(parseUpdateChannel("main"), "main");
	assert.equal(parseUpdateChannel("bogus"), "stable");
	assert.equal(defaultManifestUrl("stable"), "https://github.com/AngelGarzaDev/Pi-Durable-Harness/releases/latest/download/update-manifest.json");
	assert.match(defaultManifestUrl("main"), /raw\.githubusercontent\.com\/AngelGarzaDev\/Pi-Durable-Harness\/main\/update-manifest\.json$/);
});

test("loadConfig parses UPDATE_MODE/CHANNEL/MANIFEST_URL/POLL_MS with safe defaults", () => {
	const dflt = loadConfig({});
	assert.equal(dflt.updateMode, "off");
	assert.equal(dflt.updateChannel, "stable");
	assert.equal(dflt.updateManifestUrl, "");
	assert.equal(dflt.updatePollMs, DEFAULT_UPDATE_POLL_MS);

	const custom = loadConfig({ UPDATE_MODE: "notify", UPDATE_CHANNEL: "main", UPDATE_MANIFEST_URL: " https://x.test/m.json ", UPDATE_POLL_MS: "60000" });
	assert.equal(custom.updateMode, "notify");
	assert.equal(custom.updateChannel, "main");
	assert.equal(custom.updateManifestUrl, "https://x.test/m.json");
	assert.equal(custom.updatePollMs, 60000);

	for (const bad of ["0", "-5", "abc"]) {
		assert.equal(loadConfig({ UPDATE_POLL_MS: bad }).updatePollMs, DEFAULT_UPDATE_POLL_MS, `poll ${bad}`);
	}
	assert.equal(loadConfig({ UPDATE_MODE: "bogus" }).updateMode, "off");
	assert.equal(loadConfig({ UPDATE_CHANNEL: "bogus" }).updateChannel, "stable");
	assert.equal(loadConfig({ UPDATE_MANIFEST_URL: "a b" }).updateManifestUrl, "");
});

test("wiring: server constructs and starts the checker and exposes update in settings; About renders it; no apply path", () => {
	const server = readFileSync(join(repoRoot, "src/server.ts"), "utf8");
	assert.ok(server.includes('from "./update-check.js"'));
	assert.ok(server.includes("new UpdateChecker"));
	assert.ok(server.includes("updateChecker.start()"));
	assert.ok(server.includes("update-check.json"));
	assert.ok(server.includes("update: updateChecker.getStatus()"));
	assert.ok(!server.includes("update-apply"), "no apply endpoint in the app (D3/D4)");

	const index = readFileSync(join(repoRoot, "public/index.html"), "utf8");
	assert.ok(index.includes('id="appversion"'));
	assert.ok(index.includes('id="appupdate"'));

	const appJs = readFileSync(join(repoRoot, "public/app.js"), "utf8");
	assert.ok(appJs.includes('getElementById("appversion")'));
	assert.ok(appJs.includes('getElementById("appupdate")'));
	assert.ok(appJs.includes("Release notes"));
	assert.ok(!appJs.includes("applyUpdate"), "no apply wiring in the UI (D3/D4)");
});
