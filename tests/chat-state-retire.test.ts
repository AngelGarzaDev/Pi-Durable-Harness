// Arch B6a drill (docs/agents/PLAN.md B6): migrate -> folder-migration -> retire ->
// rollback-restore -> re-migrate deep-equals. Temp dirs only; backends closed
// in finally. The fixture mirrors tests/chat-state-migration.test.ts (full
// 15-kind cleaned legacy maps) plus the sole-source folder chat from
// tests/folder-migration.test.ts (chat-folders "7": "pdw-chat-7" with a real
// pdw-chat-7 workspace dir). settings.json deliberately has NO reviews
// section: reviews seeds from reviews.json [355, 369] instead.
import { test } from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CHAT_STATE_KINDS, chatStateDbPath, openChatStateBackend, type ChatStateBackend, type ChatStateKind } from "../src/chats/chat-state-db.ts";
import { migrateChatState, wasMigratedInProcess } from "../src/chats/chat-state-migration.ts";
import { migrateFolderlessChats } from "../src/folders/folder-migration.ts";
import { retireChatStateLegacy } from "../src/chats/chat-state-retire.ts";

const RETIRED_SETTINGS_KEYS = [
	"chatModels",
	"thinking",
	"reviews",
	"keepGoing",
	"billionContext",
	"delegates",
	"explicitStops",
	"codemodeNarrowed",
] as const;

// The 7 legacy files other than settings.json itself (LEGACY_FILES minus its
// first entry), in LEGACY_FILES order. reviews.json is retired alongside them.
const LEGACY_FILES_7 = [
	"chats.json",
	"chat-instructions.json",
	"hidden-chats.json",
	"chat-activity.json",
	"subagent-parents.json",
	"chat-folders.json",
	"voice-chats.json",
] as const;

// Every retire source: settings.json + the 7 legacy files + reviews.json.
const ALL_SOURCES = ["settings.json", ...LEGACY_FILES_7, "reviews.json"] as const;

function layout(): { root: string; workspaceRoot: string; dataDir: string } {
	const root = mkdtempSync(join(tmpdir(), "chat-state-retire-"));
	const workspaceRoot = join(root, "workspace");
	const dataDir = join(root, "data");
	mkdirSync(workspaceRoot, { recursive: true });
	mkdirSync(dataDir, { recursive: true });
	return { root, workspaceRoot, dataDir };
}

function writeJson(dir: string, name: string, value: unknown): void {
	writeFileSync(join(dir, name), JSON.stringify(value, null, 2) + "\n");
}

function readSettings(dataDir: string): Record<string, unknown> {
	return JSON.parse(readFileSync(join(dataDir, "settings.json"), "utf8")) as Record<string, unknown>;
}

function snapshotKinds(backend: ChatStateBackend): Record<ChatStateKind, Map<string, unknown>> {
	const snapshot = {} as Record<ChatStateKind, Map<string, unknown>>;
	for (const kind of CHAT_STATE_KINDS) snapshot[kind] = new Map(backend.loadKind(kind));
	return snapshot;
}

function snapshotFiles(dataDir: string, names: readonly string[]): Map<string, string> {
	const snapshot = new Map<string, string>();
	for (const name of names) snapshot.set(name, readFileSync(join(dataDir, name), "utf8"));
	return snapshot;
}

// Full fixture mirroring tests/chat-state-migration.test.ts writeFullFixture,
// with three deliberate differences: (1) NO reviews section in settings.json
// (reviews come from reviews.json [355, 369] below); (2) chat-folders.json
// additionally carries the sole-source {"7": "pdw-chat-7"} entry; (3) globals
// maxSubagents/gitRemoteUrl and phase3FolderNotice: true are present.
// phase3FolderNotice preset: folder-migration would otherwise rewrite
// settings.json to add it after migrateChatState took settings.json.bak-phase3,
// and the pre-retire .bak-phase3 bytes would no longer equal the pre-retire
// settings bytes this drill asserts.
function writeFixture(dataDir: string, workspaceRoot: string): void {
	writeJson(dataDir, "settings.json", {
		provider: "anthropic",
		modelId: "global-model",
		contextLimit: 100000,
		maxTurns: 50,
		maxSubagents: 7,
		gitRemoteUrl: "https://example.invalid/owner/repo.git",
		phase3FolderNotice: true,
		unrelatedKey: { keep: "me" },
		chatModels: {
			"1": { provider: "anthropic", modelId: "claude-one" },
			"2": { provider: "openai", modelId: "gpt-x" },
		},
		thinking: {
			"1": { level: "high" },
			"2": { level: "off" },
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
	writeJson(dataDir, "reviews.json", [355, 369]);
	// loadTitles returns a plain-object chats.json as-is.
	writeJson(dataDir, "chats.json", { "1": "First", "2": "Second" });
	// loadChatInstructions keeps only string values ("2" is dropped).
	writeJson(dataDir, "chat-instructions.json", { "1": "Be brief", "2": 42, "3": "Be detailed" });
	// loadHiddenChats keeps only numeric-string ids, deduplicated via its Set.
	writeJson(dataDir, "hidden-chats.json", ["1", "2", "abc", "2", 123, ""]);
	// loadChatActivity keeps only finite numbers ("2" is dropped).
	writeJson(dataDir, "chat-activity.json", { "1": 111, "2": "nope", "3": 333 });
	writeJson(dataDir, "subagent-parents.json", {
		"9": { role: "researcher", parentId: "1" },
		"10": { role: "", parentId: "1" },
		bad: { role: "x", parentId: "1" },
		"11": { role: "writer", parentId: "abc" },
		"12": { role: "writer", parentId: "2", extra: "strip me" },
	});
	// Migration-fixture entries (cleaned chatFolders = {"1", "4"}) plus the
	// sole-source pdw entry for chat 7, which the cleaned loader strips but
	// folder-migration's raw candidate read heals into the DB as chat-7.
	writeJson(dataDir, "chat-folders.json", {
		"1": "my-folder",
		"2": "",
		"": "somewhere",
		"3": "pdw-chat-3",
		"4": "chat-4",
		"5": "bad/slash",
		"6": 123,
		"7": "pdw-chat-7",
	});
	// loadVoiceChats keeps only string values ("folderC" is dropped).
	writeJson(dataDir, "voice-chats.json", { folderA: "1", folderB: "2", folderC: 123 });
	// Sole-source private workspace folder for chat 7 (folder-migration fixture shape).
	mkdirSync(join(workspaceRoot, "pdw-chat-7"), { recursive: true });
	writeFileSync(join(workspaceRoot, "pdw-chat-7", "hello.txt"), "hello\n");
}

test("migrate -> folder-migration -> retire -> rollback restore -> re-migrate deep-equals", () => {
	const { workspaceRoot, dataDir } = layout();
	writeFixture(dataDir, workspaceRoot);

	let snapshot: Record<ChatStateKind, Map<string, unknown>> = {} as Record<ChatStateKind, Map<string, unknown>>;
	let preRetireFiles: Map<string, string> = new Map<string, string>();
	let preSettings: Record<string, unknown> = {};
	{
		const backend = openChatStateBackend(chatStateDbPath(dataDir));
		try {
			migrateChatState(dataDir, backend);
			migrateFolderlessChats({ workspaceRoot, dataDir, backend });

			snapshot = snapshotKinds(backend);
			// The sole-source chat healed from the raw legacy candidate read.
			assert.equal(snapshot.chatFolders.get("7"), "chat-7", "pdw-chat-7 sole-source chat assigned chat-7 in DB");
			assert.equal(existsSync(join(workspaceRoot, "chat-7", "hello.txt")), true, "private folder moved into chat-7");
			// B6a count meta: effective (non-null) migrated sizes, committed with rows+meta.
			assert.equal(backend.getMeta("migrated:reviews:count"), "2", "reviews count from reviews.json [355, 369]");
			assert.equal(backend.getMeta("migrated:chatFolders:count"), "2", "chatFolders cleaned count strips pdw/garbage entries");
			assert.equal(backend.getMeta("migrated:titles:count"), "2");

			preRetireFiles = snapshotFiles(dataDir, ALL_SOURCES);
			preSettings = readSettings(dataDir);
			assert.equal(preSettings.maxSubagents, 7);
			assert.equal("reviews" in preSettings, false, "fixture settings has no reviews section (reviews.json seeds it)");

			// Disabled retire is inert: status off, files/keys/meta untouched.
			assert.deepEqual(retireChatStateLegacy(dataDir, backend, { enabled: false }), { status: "off" });
			assert.equal(backend.getMeta("retired:chatState"), undefined, "off retire sets no retired meta");
			for (const name of ALL_SOURCES) {
				assert.equal(readFileSync(join(dataDir, name), "utf8"), preRetireFiles.get(name), name + " intact after off retire");
			}

			// Enabled retire verifies, backs up, commits, then destroys legacy.
			assert.deepEqual(retireChatStateLegacy(dataDir, backend, { enabled: true }), { status: "done" });
			assert.equal(backend.getMeta("retired:chatState"), "1", "commit-point meta recorded");
			for (const name of [...LEGACY_FILES_7, "reviews.json"]) {
				assert.equal(existsSync(join(dataDir, name)), false, name + " unlinked by retire");
			}
			assert.equal(existsSync(join(dataDir, "settings.json")), true, "settings.json itself survives retire");
			for (const name of ALL_SOURCES) {
				assert.equal(
					readFileSync(join(dataDir, name + ".bak-phase3"), "utf8"),
					preRetireFiles.get(name),
					name + ".bak-phase3 holds the pre-retire bytes",
				);
			}
			assert.equal(
				readFileSync(join(dataDir, "settings.json.bak-preretire"), "utf8"),
				preRetireFiles.get("settings.json"),
				"settings.json.bak-preretire holds the pre-retire settings bytes",
			);
			const stripped = readSettings(dataDir);
			for (const key of RETIRED_SETTINGS_KEYS) {
				assert.equal(key in stripped, false, "settings key " + key + " stripped by retire");
			}
			// Globals and unrelated keys preserved exactly.
			assert.equal(stripped.maxSubagents, 7);
			assert.equal(stripped.gitRemoteUrl, preSettings.gitRemoteUrl);
			assert.equal(stripped.modelId, "global-model");
			assert.equal(stripped.provider, "anthropic");
			assert.equal(stripped.contextLimit, 100000);
			assert.equal(stripped.maxTurns, 50);
			assert.equal(stripped.phase3FolderNotice, true);
			assert.deepEqual(stripped.unrelatedKey, { keep: "me" });
			// DB state is untouched by retirement.
			assert.deepEqual(snapshotKinds(backend), snapshot, "all 15 loadKind maps unchanged by retire");
		} finally {
			backend.close();
		}
	}

	// Rollback sim (docs/UPGRADING.md shape): restore every .bak-phase3 over
	// its file (settings from the fresh .bak-preretire), delete the SQLite DB
	// and any sidecars, then re-migrate and re-run folder migration.
	for (const name of [...LEGACY_FILES_7, "reviews.json"]) {
		copyFileSync(join(dataDir, name + ".bak-phase3"), join(dataDir, name));
	}
	copyFileSync(join(dataDir, "settings.json.bak-preretire"), join(dataDir, "settings.json"));
	for (const suffix of ["", "-journal", "-wal", "-shm"]) {
		const dbSidecar = chatStateDbPath(dataDir) + suffix;
		if (existsSync(dbSidecar)) unlinkSync(dbSidecar);
	}

	const backend2 = openChatStateBackend(chatStateDbPath(dataDir));
	try {
		migrateChatState(dataDir, backend2);
		migrateFolderlessChats({ workspaceRoot, dataDir, backend: backend2 });
		assert.deepEqual(snapshotKinds(backend2), snapshot, "re-migrated loadKind maps deep-equal the pre-retire snapshot");
	} finally {
		backend2.close();
	}
});

test("retire with sources but no migration aborts and leaves files/keys intact", () => {
	const { workspaceRoot, dataDir } = layout();
	writeFixture(dataDir, workspaceRoot);
	const before = snapshotFiles(dataDir, ALL_SOURCES);

	const backend = openChatStateBackend(chatStateDbPath(dataDir));
	try {
		const result = retireChatStateLegacy(dataDir, backend, { enabled: true });
		assert.equal(result.status, "aborted");
		const reasons = result.reasons ?? [];
		assert.ok(reasons.length > 0, "abort carries reasons");
		assert.ok(reasons.some((reason) => reason.includes("migrated:")), "reasons name the missing migrated meta: " + reasons.join("; "));
		assert.equal(backend.getMeta("retired:chatState"), undefined, "no commit-point meta on abort");
		assert.equal(existsSync(join(dataDir, "settings.json.bak-preretire")), false, "abort happens before the preretire backup");
		for (const name of ALL_SOURCES) {
			assert.equal(readFileSync(join(dataDir, name), "utf8"), before.get(name), name + " intact after aborted retire");
		}
		const settings = readSettings(dataDir);
		assert.equal(settings.maxSubagents, 7);
		assert.ok("chatModels" in settings && "codemodeNarrowed" in settings, "retired settings keys intact after abort");
	} finally {
		backend.close();
	}
});

test("resume: retired meta present finishes the destructive step even when disabled", () => {
	const { workspaceRoot, dataDir } = layout();
	writeFixture(dataDir, workspaceRoot);

	const backend = openChatStateBackend(chatStateDbPath(dataDir));
	try {
		migrateChatState(dataDir, backend);
		// Simulate a crash after the commit point but mid-destructive-step:
		// retired meta is set and 3 legacy files are already unlinked, the
		// rest (and the settings keys) remain for the next boot to finish.
		backend.setMeta("retired:chatState", "1");
		for (const name of ["chats.json", "hidden-chats.json", "reviews.json"]) unlinkSync(join(dataDir, name));

		assert.deepEqual(retireChatStateLegacy(dataDir, backend, { enabled: false }), { status: "resumed" });
		for (const name of [...LEGACY_FILES_7, "reviews.json"]) {
			assert.equal(existsSync(join(dataDir, name)), false, name + " gone after resumed retire");
		}
		const settings = readSettings(dataDir);
		for (const key of RETIRED_SETTINGS_KEYS) {
			assert.equal(key in settings, false, "settings key " + key + " stripped by resumed retire");
		}
		assert.equal(settings.maxSubagents, 7, "globals preserved by resumed retire");
		assert.equal(settings.modelId, "global-model");
		// Resume is idempotent: a second disabled call resumes again without throwing.
		assert.deepEqual(retireChatStateLegacy(dataDir, backend, { enabled: false }), { status: "resumed" });
	} finally {
		backend.close();
	}
});

test("advisory tier: migrated meta without count meta logs and never aborts", () => {
	const { workspaceRoot, dataDir } = layout();
	writeFixture(dataDir, workspaceRoot);

	const backend = openChatStateBackend(chatStateDbPath(dataDir));
	try {
		// Seed only the migrated:<kind> meta (the pre-B6a shape: no :count meta),
		// isolating the advisory branch in retire step (d).
		for (const kind of CHAT_STATE_KINDS) backend.setMeta("migrated:" + kind, "1");
		assert.equal(backend.getMeta("migrated:titles:count"), undefined);
		assert.deepEqual(retireChatStateLegacy(dataDir, backend, { enabled: true }), { status: "done" });
		assert.equal(existsSync(join(dataDir, "reviews.json")), false, "advisory retire still unlinks reviews.json");
		assert.equal(existsSync(join(dataDir, "chats.json")), false, "advisory retire still unlinks legacy files");
		const settings = readSettings(dataDir);
		assert.equal("chatModels" in settings, false, "advisory retire still strips settings keys");
		assert.equal(settings.maxSubagents, 7, "globals preserved by advisory retire");
	} finally {
		backend.close();
	}
});

test("strict tier: a DB row deleted after migration aborts before backups and destructive writes", () => {
	const { workspaceRoot, dataDir } = layout();
	writeFixture(dataDir, workspaceRoot);

	const backend = openChatStateBackend(chatStateDbPath(dataDir));
	try {
		migrateChatState(dataDir, backend);
		const before = snapshotFiles(dataDir, ALL_SOURCES);
		// Tamper: delete one migrated titles row (put-null deletes), so the DB size
		// no longer equals migrated:titles:count and the entry is missing.
		backend.put("titles", "1", null);
		const result = retireChatStateLegacy(dataDir, backend, { enabled: true });
		assert.equal(result.status, "aborted");
		const reasons = result.reasons ?? [];
		assert.ok(reasons.some((reason) => reason.includes("titles")), "reasons name the strict titles failure: " + reasons.join("; "));
		assert.equal(backend.getMeta("retired:chatState"), undefined, "no commit-point meta on strict abort");
		assert.equal(existsSync(join(dataDir, "settings.json.bak-preretire")), false, "strict abort happens before backups");
		for (const name of ALL_SOURCES) {
			assert.equal(readFileSync(join(dataDir, name), "utf8"), before.get(name), name + " intact after strict abort");
		}
	} finally {
		backend.close();
	}
});

test("cross-instance: reopened backend that did not migrate this boot retires advisory, not strict", () => {
	const { workspaceRoot, dataDir } = layout();
	writeFixture(dataDir, workspaceRoot);

	// Backend A migrates every kind, then closes. The WeakMap records A (the
	// variable stays reachable below, so the entry survives the close).
	const backendA = openChatStateBackend(chatStateDbPath(dataDir));
	try {
		migrateChatState(dataDir, backendA);
	} finally {
		backendA.close();
	}

	// Backend B is a fresh instance on the same DB file in the same process.
	// It migrated nothing this boot (meta is present, so migrate would skip
	// anyway — retire is called directly, as a post-soak server boot would).
	const backendB = openChatStateBackend(chatStateDbPath(dataDir));
	try {
		assert.equal(wasMigratedInProcess(backendA, "titles"), true, "A migrated titles this process");
		assert.equal(wasMigratedInProcess(backendB, "titles"), false, "B migrated nothing this process");
		// Tamper via B: delete one seeded titles row, so the strict tier WOULD
		// abort (db size != migrated:titles:count, entry missing) if it applied.
		assert.equal(backendB.loadKind("titles").get("1"), "First", "seeded titles row present pre-tamper");
		backendB.put("titles", "1", null);
		// Advisory path: retire proceeds, legacy files are gone, done.
		assert.deepEqual(retireChatStateLegacy(dataDir, backendB, { enabled: true }), { status: "done" });
		for (const name of [...LEGACY_FILES_7, "reviews.json"]) {
			assert.equal(existsSync(join(dataDir, name)), false, name + " unlinked by advisory retire");
		}
		const settings = readSettings(dataDir);
		assert.equal("chatModels" in settings, false, "advisory retire still strips settings keys");
		assert.equal(settings.maxSubagents, 7, "globals preserved by advisory retire");
		assert.equal(wasMigratedInProcess(backendA, "titles"), true, "A still recorded after B's retire");
		assert.equal(wasMigratedInProcess(backendB, "titles"), false, "B still recorded nothing after its retire");
	} finally {
		backendB.close();
	}
});
