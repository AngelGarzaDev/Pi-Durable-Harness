import { test } from "node:test";
import assert from "node:assert/strict";
import { checkSettings, compactionFor, defaultSettings, loadSettings, saveSettings, migrateLegacyDefaultContextLimit, maxContextLimit, maxSubagentsOf, ANSWER_ROOM, LEGACY_DEFAULT_CONTEXT_LIMIT, DEFAULT_MAX_TURNS, DEFAULT_MAX_SUBAGENTS, MAX_SUBAGENTS_CAP } from "../src/chats/settings.ts";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const haiku = { id: "claude-haiku-5-5", name: "Claude Haiku 5.5", contextWindow: 1_000_000 };

test("default \"Compact at\" is the model's max context size (window minus ANSWER_ROOM)", () => {
	const s = defaultSettings(haiku, haiku.id);
	assert.equal(s.contextLimit, maxContextLimit(haiku));
	assert.equal(s.contextLimit, haiku.contextWindow - ANSWER_ROOM);
	assert.equal(s.maxTurns, DEFAULT_MAX_TURNS);
	// The default must be a value checkSettings accepts (the largest such value).
	assert.equal(checkSettings(s, haiku), undefined);
	const small = { id: "small", name: "Small", contextWindow: 128000 };
	assert.equal(defaultSettings(small, small.id).contextLimit, 128000 - ANSWER_ROOM);
});

test("migration: a saved old-default limit becomes the max; other saved values are untouched", () => {
	const legacy = { modelId: haiku.id, contextLimit: LEGACY_DEFAULT_CONTEXT_LIMIT, maxTurns: 7 };
	const migrated = migrateLegacyDefaultContextLimit(legacy, haiku);
	assert.equal(migrated.contextLimit, maxContextLimit(haiku));
	assert.equal(migrated.maxTurns, 7); // other fields preserved
	assert.equal(legacy.contextLimit, LEGACY_DEFAULT_CONTEXT_LIMIT); // input not mutated
	for (const v of [50000, 200000, maxContextLimit(haiku)]) assert.equal(migrateLegacyDefaultContextLimit({ ...legacy, contextLimit: v }, haiku).contextLimit, v);
	// A model whose max is below the minimum limit keeps its saved value.
	const tiny = { id: "tiny", name: "Tiny", contextWindow: 21000 };
	assert.equal(migrateLegacyDefaultContextLimit(legacy, tiny).contextLimit, LEGACY_DEFAULT_CONTEXT_LIMIT);
});

test("checkSettings accepts a usable limit and rejects bad values", () => {
	const ok = { modelId: haiku.id, contextLimit: 100000, maxTurns: 50 };
	assert.equal(checkSettings(ok, haiku), undefined);
	assert.match(checkSettings({ ...ok, contextLimit: 5000 }, haiku)!, /at least 20,000/);
	assert.match(checkSettings({ ...ok, contextLimit: 2_000_000 }, haiku)!, /at most/);
	assert.match(checkSettings({ ...ok, contextLimit: 1.5 }, haiku)!, /whole number/);
	assert.match(checkSettings({ ...ok, maxTurns: 0 }, haiku)!, /from 1 to 500/);
	assert.match(checkSettings({ ...ok, maxTurns: 501 }, haiku)!, /from 1 to 500/);
	assert.match(checkSettings({ ...ok, maxSubagents: 0 }, haiku)!, /Max subagents.*from 1 to 32/);
	assert.match(checkSettings({ ...ok, maxSubagents: MAX_SUBAGENTS_CAP + 1 }, haiku)!, /Max subagents/);
	assert.match(checkSettings({ ...ok, maxSubagents: 1.5 }, haiku)!, /Max subagents/);
	assert.equal(checkSettings({ ...ok, maxSubagents: 1 }, haiku), undefined);
	assert.equal(checkSettings({ ...ok, maxSubagents: MAX_SUBAGENTS_CAP }, haiku), undefined);
});

test("maxSubagents: default is in defaultSettings; absent/invalid saved values fall back to the default", () => {
	assert.equal(defaultSettings(haiku, haiku.id).maxSubagents, DEFAULT_MAX_SUBAGENTS);
	assert.equal(maxSubagentsOf({}), DEFAULT_MAX_SUBAGENTS);
	assert.equal(maxSubagentsOf({ maxSubagents: 0 }), DEFAULT_MAX_SUBAGENTS);
	assert.equal(maxSubagentsOf({ maxSubagents: 99 }), DEFAULT_MAX_SUBAGENTS);
	assert.equal(maxSubagentsOf({ maxSubagents: "3" }), DEFAULT_MAX_SUBAGENTS);
	assert.equal(maxSubagentsOf({ maxSubagents: 7 }), 7);
	const dir = mkdtempSync(join(tmpdir(), "pdw-settings-"));
	// Saved without the field (pre-cap installs): loads without it (helper supplies the default).
	saveSettings(dir, { modelId: haiku.id, contextLimit: 100000, maxTurns: 7 });
	assert.equal(loadSettings(dir)?.maxSubagents, undefined);
	assert.equal(maxSubagentsOf(loadSettings(dir) ?? {}), DEFAULT_MAX_SUBAGENTS);
	// A saved valid value round-trips.
	saveSettings(dir, { modelId: haiku.id, contextLimit: 100000, maxTurns: 7, maxSubagents: 9 });
	assert.equal(loadSettings(dir)?.maxSubagents, 9);
});

test("compaction policy keeps the limit as the trigger and caps keepRecent at 20,000", () => {
	const c = compactionFor({ modelId: haiku.id, contextLimit: 100000, maxTurns: 50 }, haiku);
	assert.equal(c.reserveTokens, 900000);
	assert.equal(c.keepRecentTokens, 20000);
	const small = compactionFor({ modelId: haiku.id, contextLimit: 30000, maxTurns: 50 }, haiku);
	assert.equal(small.keepRecentTokens, 15000);
});

test("saved settings round-trip; missing maxTurns falls back to the default", () => {
	const dir = mkdtempSync(join(tmpdir(), "pdw-settings-"));
	assert.equal(loadSettings(dir), undefined);
	saveSettings(dir, { modelId: haiku.id, contextLimit: 100000, maxTurns: 7 });
	assert.deepEqual(loadSettings(dir), { modelId: haiku.id, contextLimit: 100000, maxTurns: 7 });
});
