import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRegistry, Harness } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { BillionContextSettings } from "../src/extensions/billion-context/settings.ts";
import { closeSharedChatStateBackend } from "../src/chats/chat-state-shared.ts";
import { BILLION_CONTEXT_EXTENSION, billionContextExtension, billionContextOffStub } from "../src/extensions/billion-context/extension.ts";

test("billion-context is on for every chat by default", () => {
	const bc = new BillionContextSettings(mkdtempSync(join(tmpdir(), "bc-")));
	assert.equal(bc.isOn(1), true);
	assert.equal(bc.isOn(999), true);
});

test("a chat can turn it off and on again; other chats are unaffected", () => {
	const dir = mkdtempSync(join(tmpdir(), "bc-"));
	const bc = new BillionContextSettings(dir);
	assert.equal(bc.update(7, false), false);
	assert.equal(bc.isOn(7), false);
	assert.equal(bc.isOn(8), true);
	bc.update(7, true);
	assert.equal(bc.isOn(7), true);
});

test("P1b: protection config persists per chat, normalizes junk, and preserves the on switch", () => {
	const dir = mkdtempSync(join(tmpdir(), "bc-p1b-"));
	const bc = new BillionContextSettings(dir);
	bc.update(4, false);
	const cfg = bc.updateProtection(4, {
		protectedTools: [" ask_user ", "ask_user", "", 7 as unknown as string],
		protectedLatestTools: ["bash"],
		compressKeepRecent: 2.9,
		turnAligned: true,
	});
	assert.deepEqual(cfg, { on: false, protectedTools: ["ask_user"], protectedLatestTools: ["bash"], compressKeepRecent: 2, turnAligned: true });
	assert.equal(bc.isOn(4), false, "protection patch preserved on=false");
	bc.update(4, true);
	const expected = { on: true, protectedTools: ["ask_user"], protectedLatestTools: ["bash"], compressKeepRecent: 2, turnAligned: true };
	assert.deepEqual(bc.configFor(4), expected, "switch update preserved protection config");
	closeSharedChatStateBackend(dir);
	assert.deepEqual(new BillionContextSettings(dir).configFor(4), expected, "reopened backend reads the same config");
	closeSharedChatStateBackend(dir);
});

test("the switch keeps other settings.json keys", () => {
	const dir = mkdtempSync(join(tmpdir(), "bc-"));
	writeFileSync(join(dir, "settings.json"), JSON.stringify({ keepGoing: { "3": { on: true } } }));
	new BillionContextSettings(dir).update(3, false);
	const saved = JSON.parse(readFileSync(join(dir, "settings.json"), "utf8"));
	assert.deepEqual(saved.keepGoing, { "3": { on: true } });
	// B3a flip: billionContext persists as per-key SQLite backend rows now, not in settings.json, so assert via a reopened backend.
	closeSharedChatStateBackend(dir);
	assert.equal(new BillionContextSettings(dir).isOn(3), false, "the billionContext entry persisted in the backend");
	closeSharedChatStateBackend(dir);
});

test("the extension installs under its name and the off-stub has the same name (so removal targets it)", () => {
	const registry = createRegistry();
	registry.install(billionContextExtension());
	assert.equal(billionContextExtension().name, BILLION_CONTEXT_EXTENSION);
	assert.equal(billionContextOffStub().name, BILLION_CONTEXT_EXTENSION);
});

test("removing the off-stub from a conversation is stored in pi.agent and the extension stays installed", async () => {
	const dir = mkdtempSync(join(tmpdir(), "pdw-bc-"));
	const faux = fauxProvider();
	const models = createModels();
	models.setProvider(faux.provider);
	const registry = createRegistry();
	registry.install(billionContextExtension());
	const storage = await openNodeSqliteStorage(join(dir, "s.sqlite"));
	const harness = await Harness.open(storage, { models, registry }, BACKGROUND_CONTEXT);
	const model = faux.getModel();
	const root = await harness.root(BACKGROUND_CONTEXT, { agent: { model: { provider: model.provider, modelId: model.id } } });
	await root.configure({ extensions: { remove: [billionContextOffStub()] } }, BACKGROUND_CONTEXT);
	const watch = await root.watch(BACKGROUND_CONTEXT);
	watch.start(() => {});
	const agent = (watch.value.docs as Record<string, { extensions?: { remove?: string[] } }>)["pi.agent"];
	assert.deepEqual(agent?.extensions?.remove, [BILLION_CONTEXT_EXTENSION]);
	await root.configure({ extensions: null }, BACKGROUND_CONTEXT);
	const again = (watch.value.docs as Record<string, { extensions?: unknown }>)["pi.agent"];
	assert.equal(again?.extensions, undefined);
});
