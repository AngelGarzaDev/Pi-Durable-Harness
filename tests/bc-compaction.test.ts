// billion-context BC6: with folding on, Pi Durable's automatic compaction is off for the chat; switched off, it stays on.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRegistry, Harness, type Conversation } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import { applySettings, modelInfo } from "../src/agent/harness.ts";
import { defaultSettings } from "../src/chats/settings.ts";
import { billionContextExtension } from "../src/extensions/billion-context/extension.ts";

async function compactionAfter(billionContext: boolean | undefined): Promise<unknown> {
	const dir = mkdtempSync(join(tmpdir(), "pdw-bc-compaction-"));
	const faux = fauxProvider();
	const models = createModels();
	models.setProvider(faux.provider);
	models.setProvider(anthropicProvider()); // the chat's model is an anthropic one; settings need its catalogue entry
	const registry = createRegistry();
	registry.install(billionContextExtension());
	const storage = await openNodeSqliteStorage(join(dir, "s.sqlite"));
	const harness = await Harness.open(storage, { models, registry }, BACKGROUND_CONTEXT);
	const model = faux.getModel();
	const root = await harness.root(BACKGROUND_CONTEXT, { agent: { model: { provider: model.provider, modelId: model.id } } });
	const info = modelInfo(models, "claude-haiku-5-5");
	assert.ok(info, "claude-haiku-5-5 is in the anthropic catalogue");
	const s = defaultSettings(info, info.id);
	await applySettings(root as unknown as Conversation, models, s, billionContext === undefined ? {} : { billionContext });
	const watch = await root.watch(BACKGROUND_CONTEXT);
	watch.start(() => {});
	return (watch.value.docs as Record<string, { compaction?: unknown }>)["pi.agent"]?.compaction;
}

test("folding on (the default): automatic compaction is off for the chat", async () => {
	const c = (await compactionAfter(true)) as { enabled?: boolean };
	assert.equal(c.enabled, false);
});

test("folding switched off for a chat: compaction stays on", async () => {
	const c = (await compactionAfter(false)) as { enabled?: boolean };
	assert.equal(c.enabled, true);
});
