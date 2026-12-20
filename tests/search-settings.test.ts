import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
	buildSearchConfigJson,
	buildSearchPayload,
	isSearchProviderId,
	SEARCH_PROVIDERS,
	SearchSettings,
	searchEnvFor,
	searchProviderDef,
	searchSecretName,
} from "../src/integrations/search-settings.js";

function tempDataDir(): string {
	return mkdtempSync(join(tmpdir(), "pdw-search-settings-"));
}

function fakeStore(values: Record<string, string>) {
	return {
		has: (name: string) => Object.hasOwn(values, name),
		read: (name: string) => values[name],
	};
}

test("provider catalogue: exa is keyless default, searxng takes a custom URL, hosted ones need keys", () => {
	assert.equal(searchProviderDef("exa")?.needsKey, false);
	assert.equal(searchProviderDef("exa")?.envKey, "EXA_API_KEY");
	assert.equal(searchProviderDef("searxng")?.customUrl, true);
	assert.equal(searchProviderDef("searxng")?.envKey, null);
	assert.equal(searchProviderDef("brave")?.envKey, "BRAVE_API_KEY");
	assert.equal(searchProviderDef("brave")?.needsKey, true);
	assert.ok(SEARCH_PROVIDERS.length >= 10);
	assert.ok(isSearchProviderId("tavily"));
	assert.ok(!isSearchProviderId("nope"));
	assert.ok(!isSearchProviderId(42));
	assert.equal(searchSecretName("brave"), "search_brave_api_key");
});

test("settings save/load round-trips provider + trimmed self-hosted URL, and clears with empty strings", () => {
	const dir = tempDataDir();
	const settings = new SearchSettings(dir);
	assert.deepEqual(settings.load(), {});
	assert.equal(settings.save({ provider: "searxng", baseUrl: "http://192.168.1.30:8080/" }), undefined);
	assert.deepEqual(settings.load(), { provider: "searxng", baseUrl: "http://192.168.1.30:8080" });
	assert.equal(settings.save({ provider: "", baseUrl: "" }), undefined);
	assert.deepEqual(settings.load(), {});
});

test("settings save rejects unknown providers and credentialed URLs without writing", () => {
	const dir = tempDataDir();
	const settings = new SearchSettings(dir);
	assert.match(settings.save({ provider: "nope" }) ?? "", /Unknown search provider/);
	assert.deepEqual(settings.load(), {});
	assert.equal(settings.save({ provider: "brave" }), undefined);
	assert.match(settings.save({ baseUrl: "https://user:pass@example.com/" }) ?? "", /credentials/);
	assert.match(settings.save({ baseUrl: "not a url" }) ?? "", /Not a valid URL/);
	assert.match(settings.save({ baseUrl: "http://192.168.1.30:8080/?" }) ?? "", /query or fragment/);
	assert.match(settings.save({ baseUrl: "http://192.168.1.30:8080/#" }) ?? "", /query or fragment/);
	// The rejected saves changed nothing.
	assert.deepEqual(settings.load(), { provider: "brave" });
});

test("generated web-search.json carries provider choice (plus searxng ssrf trust) — never key material", () => {
	assert.equal(buildSearchConfigJson({}), "{}");
	assert.equal(buildSearchConfigJson({ provider: "searxng", baseUrl: "http://x:8080" }), '{"provider":"searxng","ssrf":{"trustEnvProxy":true}}', "searxng selections trust the egress proxy for DNS (sandbox has no resolver)");
	assert.equal(buildSearchConfigJson({ provider: "brave" }), '{"provider":"brave"}', "non-searxng selections carry no ssrf block");
});

test("env injection: only the selected provider's stored key (and the SearXNG URL) reach the server env", () => {
	const store = fakeStore({ search_brave_api_key: "brave-secret", search_tavily_api_key: "tavily-secret" });
	assert.deepEqual(searchEnvFor({ provider: "brave" }, store), { BRAVE_API_KEY: "brave-secret" });
	// Tavily selected but unsaved key there is actually saved above; use exa to prove no leak of others' keys.
	assert.deepEqual(searchEnvFor({ provider: "exa" }, store), {});
	assert.deepEqual(searchEnvFor({}, store), {});
	assert.deepEqual(searchEnvFor({ provider: "searxng", baseUrl: "http://192.168.1.30:8080" }, store), { SEARXNG_BASE_URL: "http://192.168.1.30:8080" });
	assert.deepEqual(searchEnvFor({ provider: "kagi" }, store), {});
});

test("payload carries has-key booleans only — the key value never appears in it", () => {
	const store = fakeStore({ search_brave_api_key: "super-secret-value" });
	const payload = buildSearchPayload({ provider: "brave" }, store);
	assert.equal(payload.provider, "brave");
	assert.equal(payload.baseUrl, null);
	assert.equal(payload.providers.find((p) => p.id === "brave")?.hasKey, true);
	assert.equal(payload.providers.find((p) => p.id === "tavily")?.hasKey, false);
	assert.ok(!JSON.stringify(payload).includes("super-secret-value"));
});

test("wiring pins: payload + handlers + restart + GUI + runner file seam are connected", () => {
	const read = (rel: string) => readFileSync(new URL(`../${rel}`, import.meta.url), "utf8");
	const server = read("src/server.ts");
	assert.match(server, /buildSearchPayload\(ctx\.searchSettings\.load\(\), ctx\.secretStore\)/);
	assert.match(server, /searchSettings: opened\.searchSettings/);
	const handlers = read("src/ws/handlers-system.ts");
	assert.match(handlers, /handleSearchSet/);
	assert.match(handlers, /restartBuiltin\(WEB_SEARCH_SERVER\)/);
	assert.match(handlers, /auditSecret\(ctx\.config\.dataDir, \{ action: "set", name: secretName/);
	const router = read("src/ws/router.ts");
	assert.match(router, /"search\.set": handleSearchSet/);
	assert.match(router, /"search\.key": handleSearchKey/);
	const mcp = read("src/integrations/mcp.ts");
	assert.match(mcp, /restartBuiltin\(name: string\)/);
	assert.match(mcp, /spawnNow/);
	const runner = read("runner/mcp.ts");
	assert.match(runner, /bad mcp file path/);
	assert.match(runner, /pdw-mcp-files-/);
	const sandbox = read("runner/sandbox.ts");
	assert.match(sandbox, /extraBinds/);
	const runnerServer = read("runner/server.ts");
	assert.match(runnerServer, /files: body\.files/);
	assert.match(server, /!s\.name\.startsWith\("search_"\)/);
	const secretsHandlers = read("src/ws/handlers-secrets.ts");
	assert.match(secretsHandlers, /name\.startsWith\("search_"\)/);
	const protocol = read("shared/protocol.ts");
	assert.match(protocol, /"search\.key"; provider: string; key: string/);
	const html = read("public/index.html");
	assert.match(html, /id="searchform"/);
	assert.match(html, /id="searchprovider"/);
	const app = read("public/app.js");
	assert.match(app, /showSearchSettings\(msg\.search\)/);
	assert.match(app, /type: "search\.key"/);
	assert.match(app, /type: "search\.key-remove"/);
});
