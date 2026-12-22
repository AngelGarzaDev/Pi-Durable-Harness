// Arch B2 chat-state migration importer tests: full 15-kind fixture (loadKind deep-equals
// the cleaned legacy maps, legacy files byte-identical, .bak-phase3 backups present),
// idempotent rerun, DB-wins crash-sim via pre-seeded meta, garbage legacy data, and an
// empty dataDir. Expected cleaned maps are derived from the canonical loaders' actual
// behaviour (loadTitles/loadChatInstructions/loadHiddenChats/loadChatActivity/
// loadSubagentParents/loadChatFolders/loadVoiceChats and the settings.json section reads).
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CHAT_STATE_KINDS, chatStateDbPath, openChatStateBackend, type ChatStateKind } from "../src/chats/chat-state-db.ts";
import { migrateChatState } from "../src/chats/chat-state-migration.ts";

const LEGACY_FILES = [
	"settings.json",
	"chats.json",
	"chat-instructions.json",
	"hidden-chats.json",
	"chat-activity.json",
	"subagent-parents.json",
	"chat-folders.json",
	"voice-chats.json",
] as const;

function tempDir(): string {
	return mkdtempSync(join(tmpdir(), "chat-state-migration-"));
}

function writeJson(dir: string, name: string, value: unknown): void {
	writeFileSync(join(dir, name), JSON.stringify(value, null, 2) + "\n");
}

function snapshotLegacy(dir: string): Map<string, string> {
	const snapshot = new Map<string, string>();
	for (const name of LEGACY_FILES) {
		const path = join(dir, name);
		if (existsSync(path)) snapshot.set(name, readFileSync(path, "utf8"));
	}
	return snapshot;
}

function assertLegacyUnchanged(dir: string, snapshot: Map<string, string>): void {
	for (const [name, contents] of snapshot) {
		assert.equal(readFileSync(join(dir, name), "utf8"), contents, name + " must be byte-identical");
	}
}

// A fixture DATA_DIR with all 15 kinds' legacy data. Several entries are deliberately
// garbage that the canonical loaders strip; the expected maps below are what those
// loaders actually keep.
function writeFullFixture(dir: string): Record<ChatStateKind, Map<string, unknown>> {
	writeJson(dir, "settings.json", {
		provider: "anthropic",
		modelId: "global-model",
		contextLimit: 100000,
		maxTurns: 50,
		unrelatedKey: { keep: "me" },
		chatModels: {
			"1": { provider: "anthropic", modelId: "claude-one" },
			"2": { provider: "openai", modelId: "gpt-x" },
		},
		thinking: {
			"1": { level: "high" },
			"2": { level: "off" },
		},
		reviews: {
			"1": { on: true, reviewerModel: "rev-model", reviewerProvider: "openai" },
			"2": { on: false },
		},
		keepGoing: {
			"1": { on: true, maxContinues: 3 },
			"2": { on: false, maxContinues: 1 },
		},
		billionContext: { "1": { on: false } },
		delegates: { "2": { on: false } },
		explicitStops: { "1": true, "3": true },
		codemodeNarrowed: { "2": true },
	});
	// loadTitles returns a plain-object chats.json as-is.
	writeJson(dir, "chats.json", { "1": "First", "2": "Second" });
	// loadChatInstructions keeps only string values ("2" is dropped).
	writeJson(dir, "chat-instructions.json", { "1": "Be brief", "2": 42, "3": "Be detailed" });
	// loadHiddenChats keeps only numeric-string ids, deduplicated via its Set.
	writeJson(dir, "hidden-chats.json", ["1", "2", "abc", "2", 123, ""]);
	// loadChatActivity keeps only finite numbers ("2" is dropped).
	writeJson(dir, "chat-activity.json", { "1": 111, "2": "nope", "3": 333 });
	// loadSubagentParents keeps only numeric child ids with a non-empty role and a
	// numeric parentId, and keeps only {role, parentId} ("10", "bad", "11" dropped;
	// "12" loses its extra key).
	writeJson(dir, "subagent-parents.json", {
		"9": { role: "researcher", parentId: "1" },
		"10": { role: "", parentId: "1" },
		bad: { role: "x", parentId: "1" },
		"11": { role: "writer", parentId: "abc" },
		"12": { role: "writer", parentId: "2", extra: "strip me" },
	});
	// loadChatFolders strips "" keys/values and pdw-chat-<digits> values and requires a
	// valid folder name; chat-<digits> unfiled folders are kept.
	writeJson(dir, "chat-folders.json", {
		"1": "my-folder",
		"2": "",
		"": "somewhere",
		"3": "pdw-chat-3",
		"4": "chat-4",
		"5": "bad/slash",
		"6": 123,
	});
	// loadVoiceChats keeps only string values ("folderC" is dropped).
	writeJson(dir, "voice-chats.json", { folderA: "1", folderB: "2", folderC: 123 });

	return {
		chatModels: new Map<string, unknown>([
			["1", { provider: "anthropic", modelId: "claude-one" }],
			["2", { provider: "openai", modelId: "gpt-x" }],
		]),
		thinking: new Map<string, unknown>([
			["1", { level: "high" }],
			["2", { level: "off" }],
		]),
		reviews: new Map<string, unknown>([
			["1", { on: true, reviewerModel: "rev-model", reviewerProvider: "openai" }],
			["2", { on: false }],
		]),
		keepGoing: new Map<string, unknown>([
			["1", { on: true, maxContinues: 3 }],
			["2", { on: false, maxContinues: 1 }],
		]),
		billionContext: new Map<string, unknown>([["1", { on: false }]]),
		delegates: new Map<string, unknown>([["2", { on: false }]]),
		// delegateBudgets has no legacy source (born in the DB at delegate spawn): migrates empty.
		delegateBudgets: new Map<string, unknown>(),
		explicitStops: new Map<string, unknown>([
			["1", true],
			["3", true],
		]),
		codemodeNarrowed: new Map<string, unknown>([["2", true]]),
		titles: new Map<string, unknown>([
			["1", "First"],
			["2", "Second"],
		]),
		chatInstructions: new Map<string, unknown>([
			["1", "Be brief"],
			["3", "Be detailed"],
		]),
		hiddenChats: new Map<string, unknown>([
			["1", true],
			["2", true],
		]),
		chatActivity: new Map<string, unknown>([
			["1", 111],
			["3", 333],
		]),
		subagentParents: new Map<string, unknown>([
			["9", { role: "researcher", parentId: "1" }],
			["12", { role: "writer", parentId: "2" }],
		]),
		chatFolders: new Map<string, unknown>([
			["1", "my-folder"],
			["4", "chat-4"],
		]),
		voiceChats: new Map<string, unknown>([
			["folderA", "1"],
			["folderB", "2"],
		]),
	};
}

test("full fixture: loadKind deep-equals cleaned legacy maps, legacy untouched, backups present", () => {
	const dir = tempDir();
	const expected = writeFullFixture(dir);
	const before = snapshotLegacy(dir);
	const backend = openChatStateBackend(chatStateDbPath(dir));
	try {
		const summary = migrateChatState(dir, backend);
		for (const kind of CHAT_STATE_KINDS) {
			assert.deepEqual(backend.loadKind(kind), expected[kind], "kind " + kind);
			assert.equal(backend.getMeta("migrated:" + kind), "1", "meta for " + kind);
			assert.equal(summary.migrated[kind], expected[kind].size, "migrated rows for " + kind);
		}
		assert.deepEqual(summary.skipped, []);
		// Dropped = raw entry count - cleaned entry count, where countable.
		assert.equal(summary.dropped.chatModels, 0);
		assert.equal(summary.dropped.titles, 0);
		assert.equal(summary.dropped.chatInstructions, 1);
		assert.equal(summary.dropped.hiddenChats, 4);
		assert.equal(summary.dropped.chatActivity, 1);
		assert.equal(summary.dropped.subagentParents, 3);
		assert.equal(summary.dropped.chatFolders, 5);
		assert.equal(summary.dropped.voiceChats, 1);
		assertLegacyUnchanged(dir, before);
		for (const name of LEGACY_FILES) {
			const backup = join(dir, name + ".bak-phase3");
			assert.equal(existsSync(backup), true, name + ".bak-phase3 exists");
			assert.equal(readFileSync(backup, "utf8"), before.get(name), name + " backup holds the original contents");
		}
	} finally {
		backend.close();
	}
});

test("idempotent rerun: all kinds skipped, loadKind unchanged", () => {
	const dir = tempDir();
	const expected = writeFullFixture(dir);
	const backend = openChatStateBackend(chatStateDbPath(dir));
	try {
		migrateChatState(dir, backend);
		const again = migrateChatState(dir, backend);
		assert.deepEqual(again.skipped, [...CHAT_STATE_KINDS]);
		for (const kind of CHAT_STATE_KINDS) {
			assert.equal(again.migrated[kind], 0, "migrated rows for " + kind);
			assert.equal(again.dropped[kind], 0, "dropped for " + kind);
			assert.deepEqual(backend.loadKind(kind), expected[kind], "kind " + kind);
		}
	} finally {
		backend.close();
	}
});

test("crash-sim / DB wins: pre-seeded kinds survive untouched, other kinds migrate from legacy", () => {
	const dir = tempDir();
	const backend = openChatStateBackend(chatStateDbPath(dir));
	try {
		// Pre-seed two kinds exactly as a crashed/earlier migration would have left them:
		// rows plus meta in the DB, with no legacy files written yet.
		backend.put("titles", "99", "Seeded title");
		backend.setMeta("migrated:titles", "1");
		backend.put("chatActivity", "99", 999);
		backend.setMeta("migrated:chatActivity", "1");
		// Now write DIFFERENT legacy values for those kinds (and the full fixture) on disk.
		const expected = writeFullFixture(dir);

		const summary = migrateChatState(dir, backend);
		assert.deepEqual(summary.skipped, ["titles", "chatActivity"]);
		assert.equal(summary.migrated.titles, 0);
		assert.equal(summary.migrated.chatActivity, 0);
		// The pre-seeded DB values survive untouched; the differing legacy values for
		// these kinds ("1"/"2"/"3" from the fixture) are NOT merged in.
		assert.deepEqual(backend.loadKind("titles"), new Map<string, unknown>([["99", "Seeded title"]]));
		assert.deepEqual(backend.loadKind("chatActivity"), new Map<string, unknown>([["99", 999]]));
		// Every other kind migrates from legacy as usual.
		for (const kind of CHAT_STATE_KINDS) {
			if (kind === "titles" || kind === "chatActivity") continue;
			assert.deepEqual(backend.loadKind(kind), expected[kind], "kind " + kind);
		}
	} finally {
		backend.close();
	}
});

test("garbage: non-object section, garbage entries, and malformed JSON migrate as cleaned/empty without throwing", () => {
	const dir = tempDir();
	writeJson(dir, "settings.json", {
		modelId: "global-model",
		chatModels: "nope",
		thinking: { "1": { level: "high" } },
		// ExplicitStopSettings.all() keeps only value === true entries.
		explicitStops: { "1": true, "2": "yes", "3": 1, "4": false },
		codemodeNarrowed: { "1": true, "2": "no" },
	});
	writeFileSync(join(dir, "hidden-chats.json"), "{oops");
	const backend = openChatStateBackend(chatStateDbPath(dir));
	try {
		let summary: ReturnType<typeof migrateChatState> | undefined;
		assert.doesNotThrow(() => {
			summary = migrateChatState(dir, backend);
		});
		assert.ok(summary);
		// Non-object section migrates as empty (its entry count is not countable, so dropped = 0).
		assert.deepEqual(backend.loadKind("chatModels"), new Map<string, unknown>());
		assert.equal(summary.migrated.chatModels, 0);
		assert.equal(summary.dropped.chatModels, 0);
		// Garbage entries in explicitStops/codemodeNarrowed are dropped and counted.
		assert.deepEqual(backend.loadKind("explicitStops"), new Map<string, unknown>([["1", true]]));
		assert.equal(summary.dropped.explicitStops, 3);
		assert.deepEqual(backend.loadKind("codemodeNarrowed"), new Map<string, unknown>([["1", true]]));
		assert.equal(summary.dropped.codemodeNarrowed, 1);
		// Malformed hidden-chats.json migrates as empty (unparseable: dropped not countable, so 0).
		assert.deepEqual(backend.loadKind("hiddenChats"), new Map<string, unknown>());
		assert.equal(summary.dropped.hiddenChats, 0);
		// The valid section in the same settings.json still migrates normally.
		assert.deepEqual(backend.loadKind("thinking"), new Map<string, unknown>([["1", { level: "high" }]]));
		// Corrupt kinds still get their meta, so a rerun skips them instead of retrying garbage.
		for (const kind of ["chatModels", "explicitStops", "codemodeNarrowed", "hiddenChats"] as ChatStateKind[]) {
			assert.equal(backend.getMeta("migrated:" + kind), "1", "meta for " + kind);
		}
		// Both present sources were backed up before migration, garbage and all.
		assert.equal(existsSync(join(dir, "settings.json.bak-phase3")), true);
		assert.equal(readFileSync(join(dir, "hidden-chats.json.bak-phase3"), "utf8"), "{oops");
	} finally {
		backend.close();
	}
});

test("empty dataDir: no throw, every kind loads as {}, meta set for all kinds", () => {
	const dir = tempDir();
	const backend = openChatStateBackend(chatStateDbPath(dir));
	try {
		const summary = migrateChatState(dir, backend);
		assert.deepEqual(summary.skipped, []);
		for (const kind of CHAT_STATE_KINDS) {
			assert.deepEqual(backend.loadKind(kind), new Map<string, unknown>(), "kind " + kind);
			assert.equal(backend.getMeta("migrated:" + kind), "1", "meta for " + kind);
			assert.equal(summary.migrated[kind], 0, "migrated rows for " + kind);
			assert.equal(summary.dropped[kind], 0, "dropped for " + kind);
		}
		// Nothing existed to back up.
		assert.equal(existsSync(join(dir, "settings.json.bak-phase3")), false);
	} finally {
		backend.close();
	}
});

// Arch B3a reviews.json extension: when the settings.json reviews section is undefined,
// migrateChatState mirrors ReviewSettings.migrateFromReviewsFile (src/agent/review.ts:66-77) —
// numeric ids in reviews.json seed { on: true }, junk does not — instead of seeding empty.

test("reviews: undefined settings section seeds from reviews.json numeric ids, legacy untouched", () => {
	const dir = tempDir();
	writeJson(dir, "settings.json", { provider: "anthropic", modelId: "global-model" });
	const reviewsJson = JSON.stringify([1, "x", 2, 2, null, 3]);
	writeFileSync(join(dir, "reviews.json"), reviewsJson);
	const settingsBefore = readFileSync(join(dir, "settings.json"), "utf8");
	const backend = openChatStateBackend(chatStateDbPath(dir));
	try {
		const summary = migrateChatState(dir, backend);
		assert.deepEqual(
			backend.loadKind("reviews"),
			new Map<string, unknown>([
				["1", { on: true }],
				["2", { on: true }],
				["3", { on: true }],
			]),
			"only numeric ids seed, as { on: true }",
		);
		assert.equal(summary.migrated.reviews, 3);
		// Raw 6 entries (incl. the duplicate 2) minus 3 seeded = 3 dropped.
		assert.equal(summary.dropped.reviews, 3);
		assert.equal(backend.getMeta("migrated:reviews"), "1");
		assert.equal(readFileSync(join(dir, "reviews.json"), "utf8"), reviewsJson, "reviews.json is read-only for the importer");
		assert.equal(readFileSync(join(dir, "settings.json"), "utf8"), settingsBefore, "settings.json is read-only for the importer");
	} finally {
		backend.close();
	}
});

test("reviews: a defined settings section (incl. null) wins over reviews.json, as in B2", () => {
	const cases: { reviews: unknown; expected: Map<string, unknown>; dropped: number }[] = [
		{ reviews: { "9": { on: false } }, expected: new Map<string, unknown>([["9", { on: false }]]), dropped: 0 },
		{ reviews: null, expected: new Map<string, unknown>(), dropped: 0 },
	];
	for (const { reviews, expected, dropped } of cases) {
		const dir = tempDir();
		writeJson(dir, "settings.json", { provider: "anthropic", modelId: "global-model", reviews });
		writeFileSync(join(dir, "reviews.json"), JSON.stringify([1, 2]));
		const backend = openChatStateBackend(chatStateDbPath(dir));
		try {
			const summary = migrateChatState(dir, backend);
			assert.deepEqual(backend.loadKind("reviews"), expected, "settings section " + JSON.stringify(reviews) + " migrates as in B2");
			assert.equal(summary.migrated.reviews, expected.size);
			assert.equal(summary.dropped.reviews, dropped);
		} finally {
			backend.close();
		}
	}
});

test("reviews: missing, corrupt, or non-array reviews.json seeds empty without throwing", () => {
	const scenarios: { name: string; contents: string | undefined; dropped: number }[] = [
		{ name: "missing", contents: undefined, dropped: 0 },
		{ name: "corrupt", contents: "{oops", dropped: 0 },
		// Non-array follows the ReviewSettings guard (Array.isArray check): nothing seeds.
		// Its single object key counts as a dropped raw entry, like the other file kinds.
		{ name: "non-array", contents: JSON.stringify({ "1": true }), dropped: 1 },
	];
	for (const { name, contents, dropped } of scenarios) {
		const dir = tempDir();
		writeJson(dir, "settings.json", { provider: "anthropic", modelId: "global-model" });
		if (contents !== undefined) writeFileSync(join(dir, "reviews.json"), contents);
		const backend = openChatStateBackend(chatStateDbPath(dir));
		try {
			const summary = migrateChatState(dir, backend);
			assert.deepEqual(backend.loadKind("reviews"), new Map<string, unknown>(), name + " reviews.json seeds empty");
			assert.equal(summary.migrated.reviews, 0, name);
			assert.equal(summary.dropped.reviews, dropped, name);
			assert.equal(backend.getMeta("migrated:reviews"), "1", name + " still records the kind as migrated");
		} finally {
			backend.close();
		}
	}
});
