// Thinking levels: global default (Settings), workspace override, per-chat override, clamped to the model.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { clampThinkingLevel, createModels, getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai";
import { FileCredentialStore, LayeredCredentialStore } from "../src/secrets/credentials.ts";
import { SecretStore } from "../src/secrets/secret-store.ts";
import { DEFAULT_THINKING, isThinkingLevel, loadSettings, saveSettings } from "../src/chats/settings.ts";
import { modelInfo } from "../src/agent/harness.ts";
import { ThinkingSettings } from "../src/chats/thinking.ts";
import { checkWorkspaceConfig, resolveSettings } from "../src/folders/workspace-config.ts";

function models() {
	const dir = mkdtempSync(join(tmpdir(), "pdw-thinking-"));
	const credentials = new LayeredCredentialStore(new FileCredentialStore(join(dir, "credentials.json")), new SecretStore(dir, randomBytes(32)));
	const m = createModels({ credentials });
	m.setProvider(anthropicProvider());
	m.setProvider(openaiProvider());
	return m;
}

test("isThinkingLevel accepts the seven levels and rejects others; default is off", () => {
	for (const l of ["off", "minimal", "low", "medium", "high", "xhigh", "max"]) assert.equal(isThinkingLevel(l), true, l);
	assert.equal(isThinkingLevel("bogus"), false);
	assert.equal(isThinkingLevel(null), false);
	assert.equal(DEFAULT_THINKING, "off");
});

test("global settings round-trip the thinking level; old files without it load without one", () => {
	const dir = mkdtempSync(join(tmpdir(), "pdw-think-settings-"));
	saveSettings(dir, { provider: "anthropic", modelId: "claude-haiku-5-5", thinkingLevel: "high", contextLimit: 100000, maxTurns: 10 });
	assert.equal(loadSettings(dir)?.thinkingLevel, "high");
	const dir2 = mkdtempSync(join(tmpdir(), "pdw-think-settings-"));
	saveSettings(dir2, { modelId: "claude-haiku-5-5", contextLimit: 100000, maxTurns: 10 });
	assert.equal(loadSettings(dir2)?.thinkingLevel, undefined);
});

test("per-chat override: set, read, clear back to inherit", () => {
	const dir = mkdtempSync(join(tmpdir(), "pdw-think-chat-"));
	const t = new ThinkingSettings(dir);
	assert.equal(t.get(1), null, "no override means inherit");
	assert.equal(t.update(1, "low"), "low");
	assert.equal(t.get(1), "low");
	assert.equal(t.get(2), null, "other chats unaffected");
	assert.equal(t.update(1, null), null);
	assert.equal(t.get(1), null);
});

test("reasoning models support more than off; non-reasoning only off; clamp falls back", () => {
	const m = models();
	// claude-sonnet-4-5 and gpt-4 were dropped from the pi-ai 1.9 catalog; haiku-5-5 is reasoning with an
	// explicit "high" level, gpt-4.1 is non-reasoning (only "off").
	const reasoning = modelInfo(m, "claude-haiku-5-5", "anthropic");
	assert.ok(reasoning);
	assert.ok(reasoning.thinkingLevels?.includes("off"));
	assert.ok((reasoning.thinkingLevels?.length ?? 0) > 1);
	const raw = m.getModel("anthropic", reasoning.id)!;
	assert.equal(clampThinkingLevel(raw, "high"), "high");
	const plain = m.getModel("openai", "gpt-4.1")!;
	assert.deepEqual(getSupportedThinkingLevels(plain), ["off"]);
	assert.equal(clampThinkingLevel(plain, "high"), "off");
});
test("workspace config can override thinking and resolveSettings layers it", () => {
	const m = models();
	const global = { provider: "anthropic", modelId: "claude-haiku-5-5", thinkingLevel: "off", contextLimit: 100000, maxTurns: 50 };
	const lookup = (id: string, p?: string) => modelInfo(m, id, p);
	const checked = checkWorkspaceConfig({ thinkingLevel: "medium" }, global, lookup);
	assert.ok(!("error" in checked), JSON.stringify(checked));
	if (!("error" in checked)) assert.equal(resolveSettings(global, checked.config, lookup).thinkingLevel, "medium");
	const bad = checkWorkspaceConfig({ thinkingLevel: "bogus" }, global, lookup);
	assert.ok("error" in bad, "an unknown thinking level must be refused");
});
