// Multi-provider support: Meta Muse + standard OpenAI alongside Anthropic (pi-ai 1.6.0 ships all three).
// Covers provider identity in settings, key format checks, per-provider secret storage, and that the
// catalog lookup finds Muse / OpenAI models under their own provider and not under Anthropic.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { createModels } from "@earendil-works/pi-ai";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai";
import { metaProvider } from "@earendil-works/pi-ai/providers/meta";
import { checkProviderKeyFormat, isProviderId, PROVIDER_SECRET_BY_ID } from "../src/secrets/credentials.ts";
import { FileCredentialStore, LayeredCredentialStore } from "../src/secrets/credentials.ts";
import { SecretStore } from "../src/secrets/secret-store.ts";
import { providerOf, loadSettings, saveSettings } from "../src/chats/settings.ts";
import { modelInfo, listModels } from "../src/agent/harness.ts";
import { checkWorkspaceConfig, resolveSettings } from "../src/folders/workspace-config.ts";

function models() {
	const dir = mkdtempSync(join(tmpdir(), "pdw-multi-"));
	const credentials = new LayeredCredentialStore(new FileCredentialStore(join(dir, "credentials.json")), new SecretStore(dir, randomBytes(32)));
	const m = createModels({ credentials });
	m.setProvider(anthropicProvider());
	m.setProvider(openaiProvider());
	m.setProvider(metaProvider());
	return m;
}

test("providerOf defaults to anthropic and accepts openai/meta", () => {
	assert.equal(providerOf({}), "anthropic");
	assert.equal(providerOf({ provider: "openai" }), "openai");
	assert.equal(providerOf({ provider: "meta" }), "meta");
	assert.equal(providerOf({ provider: "bogus" }), "anthropic");
	assert.equal(isProviderId("meta"), true);
	assert.equal(isProviderId("nope"), false);
});

test("settings round-trip keeps the provider, and old files without one still load", () => {
	const dir = mkdtempSync(join(tmpdir(), "pdw-multi-settings-"));
	saveSettings(dir, { provider: "meta", modelId: "muse-ember-1.0", contextLimit: 100000, maxTurns: 10 });
	assert.deepEqual(loadSettings(dir), { provider: "meta", modelId: "muse-ember-1.0", contextLimit: 100000, maxTurns: 10 });
	const dir2 = mkdtempSync(join(tmpdir(), "pdw-multi-settings-"));
	saveSettings(dir2, { modelId: "claude-haiku-5-5", contextLimit: 100000, maxTurns: 10 });
	assert.deepEqual(loadSettings(dir2), { modelId: "claude-haiku-5-5", contextLimit: 100000, maxTurns: 10 });
	assert.equal(providerOf(loadSettings(dir2)!), "anthropic");
});

test("key format checks per provider, without any live call", () => {
	assert.equal(checkProviderKeyFormat("anthropic", "sk-ant-12345678901234567890"), undefined);
	assert.match(checkProviderKeyFormat("anthropic", "sk-12345678901234567890")!, /sk-ant-/);
	assert.equal(checkProviderKeyFormat("openai", "sk-12345678901234567890"), undefined);
	assert.match(checkProviderKeyFormat("openai", "not-a-key")!, /sk-/);
	assert.equal(checkProviderKeyFormat("meta", "meta-test-key-1234567890"), undefined);
	assert.match(checkProviderKeyFormat("meta", "short")!, /length/);
	assert.equal(checkProviderKeyFormat("bogus", "whatever1234567890"), "Unknown provider.");
});

test("catalog lookup finds Muse under meta, GPT under openai, Haiku under anthropic, and not cross-provider", () => {
	const m = models();
	const muse = modelInfo(m, "muse-ember-1.0", "meta");
	assert.ok(muse, "muse-ember-1.0 should exist under meta");
	assert.equal(muse.provider, "meta");
	assert.ok(muse.contextWindow > 0);
	assert.equal(modelInfo(m, "muse-ember-1.0", "anthropic"), undefined);
	assert.equal(modelInfo(m, "muse-ember-1.0")?.provider, "meta", "provider-less lookup searches all providers");
	const haiku = modelInfo(m, "claude-haiku-5-5", "anthropic");
	assert.equal(haiku?.provider, "anthropic");
	const gpt = modelInfo(m, "gpt-4.1", "openai");
	assert.ok(gpt, "gpt-4.1 should exist under openai");
	assert.equal(gpt.provider, "openai");
	const all = listModels(m);
	assert.ok(all.some((x) => x.provider === "meta" && x.id.startsWith("muse-")), "listModels includes Muse models");
	assert.ok(all.some((x) => x.provider === "openai"), "listModels includes OpenAI models");
	assert.ok(all.some((x) => x.provider === "anthropic"), "listModels includes Anthropic models");
});

test("per-provider keys live in the store under distinct names", async () => {
	const dir = mkdtempSync(join(tmpdir(), "pdw-multi-keys-"));
	const secrets = new SecretStore(dir, randomBytes(32));
	const credentials = new LayeredCredentialStore(new FileCredentialStore(join(dir, "credentials.json")), secrets);
	await credentials.modify("openai", async () => ({ type: "api_key", key: "sk-openai-1234567890" }));
	await credentials.modify("meta", async () => ({ type: "api_key", key: "meta-key-1234567890" }));
	assert.equal(PROVIDER_SECRET_BY_ID.openai, "openai_api_key");
	assert.equal(PROVIDER_SECRET_BY_ID.meta, "meta_api_key");
	assert.equal(secrets.read("openai_api_key"), "sk-openai-1234567890");
	assert.equal(secrets.read("meta_api_key"), "meta-key-1234567890");
	assert.deepEqual((await credentials.list()).map((x) => x.providerId).sort(), ["meta", "openai"]);
});

test("workspace config can pin a folder to a Meta/OpenAI model and resolves it", () => {
	const m = models();
	const global = { provider: "anthropic", modelId: "claude-haiku-5-5", contextLimit: 100000, maxTurns: 50 };
	const lookup = (id: string, p?: string) => modelInfo(m, id, p);
	const checked = checkWorkspaceConfig({ provider: "meta", modelId: "muse-ember-1.0", contextLimit: 100000 }, global, lookup);
	assert.ok(!("error" in checked), JSON.stringify(checked));
	if (!("error" in checked)) {
		const resolved = resolveSettings(global, checked.config, lookup);
		assert.equal(resolved.provider, "meta");
		assert.equal(resolved.modelId, "muse-ember-1.0");
	}
	const bad = checkWorkspaceConfig({ provider: "anthropic", modelId: "muse-ember-1.0" }, global, lookup);
	assert.ok("error" in bad, "a Muse model under anthropic must be refused");
});
