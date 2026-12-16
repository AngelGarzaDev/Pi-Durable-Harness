// Phase 3 start-up migration (src/folders/folder-migration.ts): folderless chats move from their private
// pdw-chat-<id> folders into real chat-<id> folders, per-chat internet overrides fold into the
// folder's workspace config, and legacy "" secret grants copy to newly assigned folders only.
// Temp dirs only; a second run must change nothing.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { migrateFolderlessChats } from "../src/folders/folder-migration.js";
import { closeSharedChatStateBackend, sharedChatStateBackend } from "../src/chats/chat-state-shared.js";

function layout() {
	const root = mkdtempSync(join(tmpdir(), "pdw-folder-migration-"));
	const workspaceRoot = join(root, "workspace");
	const dataDir = join(root, "data");
	mkdirSync(workspaceRoot, { recursive: true });
	mkdirSync(dataDir, { recursive: true });
	return { workspaceRoot, dataDir };
}

function writeJson(path: string, value: unknown): void {
	writeFileSync(path, JSON.stringify(value, null, 2) + "\n");
}

function readJson(path: string): any {
	return JSON.parse(readFileSync(path, "utf8"));
}

function put(workspaceRoot: string, name: string, text: string): void {
	const path = join(workspaceRoot, name);
	mkdirSync(join(path, ".."), { recursive: true });
	writeFileSync(path, text);
}

// B4c flip: call sites pass a shared backend in (open+migrate on first use, before any
// folder-migration write) and close it in finally; chatFolders now live in that backend.
function migrate(workspaceRoot: string, dataDir: string) {
	const backend = sharedChatStateBackend(dataDir);
	try {
		return migrateFolderlessChats({ workspaceRoot, dataDir, backend });
	} finally {
		closeSharedChatStateBackend(dataDir);
	}
}

// B4c flip: read the migrated folder map from the backend kind, not chat-folders.json.
function backendFolders(dataDir: string): Record<string, string> {
	const backend = sharedChatStateBackend(dataDir);
	try {
		return Object.fromEntries(backend.loadKind("chatFolders")) as Record<string, string>;
	} finally {
		closeSharedChatStateBackend(dataDir);
	}
}

test("(a) a folderless chat's private folder moves to chat-<id>, map written, contents preserved", () => {
	const { workspaceRoot, dataDir } = layout();
	writeJson(join(dataDir, "chat-folders.json"), { "7": "pdw-chat-7" });
	const legacyBefore = readFileSync(join(dataDir, "chat-folders.json"), "utf8");
	put(workspaceRoot, "pdw-chat-7/hello.txt", "hello\n");
	put(workspaceRoot, "pdw-chat-7/sub/nested.txt", "nested\n");

	const result = migrate(workspaceRoot, dataDir);

	assert.deepEqual(result.assigned, ["7"]);
	assert.deepEqual(result.moved, ["7"]);
	assert.deepEqual(result.adoptIds, ["7"], "the runner-adopt list carries newly assigned numeric chats");
	assert.equal(result.foldedOverrides, 0);
	assert.equal(result.notice, true);
	// B4c flip: migrated map is in the backend chatFolders kind; legacy file is unchanged.
	assert.deepEqual(backendFolders(dataDir), { "7": "chat-7" });
	assert.equal(readFileSync(join(dataDir, "chat-folders.json"), "utf8"), legacyBefore, "legacy chat-folders.json not rewritten");
	assert.equal(readFileSync(join(workspaceRoot, "chat-7/hello.txt"), "utf8"), "hello\n");
	assert.equal(readFileSync(join(workspaceRoot, "chat-7/sub/nested.txt"), "utf8"), "nested\n");
	assert.equal(existsSync(join(workspaceRoot, "pdw-chat-7")), false, "the private folder is gone");
});

test("(b) a second run is idempotent: nothing assigned, moved or folded, files unchanged", () => {
	const { workspaceRoot, dataDir } = layout();
	writeJson(join(dataDir, "chat-folders.json"), { "8": "" });
	const legacyBefore = readFileSync(join(dataDir, "chat-folders.json"), "utf8");
	put(workspaceRoot, "pdw-chat-8/data.txt", "data\n");

	const first = migrate(workspaceRoot, dataDir);
	assert.equal(first.notice, true);
	// B4c flip: byte-stability is now backend stability (legacy bytes never move either).
	const foldersAfterFirst = backendFolders(dataDir);
	assert.deepEqual(foldersAfterFirst, { "8": "chat-8" });
	const settingsAfterFirst = readFileSync(join(dataDir, "settings.json"), "utf8");

	const second = migrate(workspaceRoot, dataDir);
	assert.deepEqual(second.assigned, []);
	assert.deepEqual(second.moved, []);
	assert.deepEqual(second.adoptIds, ["8"], "pre-existing chat-<id> mappings stay on the adopt list so a failed adopt retries");
	assert.equal(second.foldedOverrides, 0);
	assert.equal(second.notice, false);
	assert.deepEqual(backendFolders(dataDir), foldersAfterFirst, "backend chatFolders unchanged on second run");
	assert.equal(readFileSync(join(dataDir, "chat-folders.json"), "utf8"), legacyBefore, "legacy chat-folders.json unchanged");
	assert.equal(readFileSync(join(dataDir, "settings.json"), "utf8"), settingsAfterFirst, "the one-time flag is left untouched, not flipped back");
	assert.equal(readJson(join(dataDir, "settings.json")).phase3FolderNotice, true);
	assert.equal(readFileSync(join(workspaceRoot, "chat-8/data.txt"), "utf8"), "data\n");
	assert.equal(existsSync(join(workspaceRoot, "pdw-chat-8")), false);
});

test("(c) chatInternet overrides fold into workspace-config internet; settings key removed, flag set", () => {
	const { workspaceRoot, dataDir } = layout();
	writeJson(join(dataDir, "chat-folders.json"), { "9": "pdw-chat-9", "10": "notes" });
	put(workspaceRoot, "pdw-chat-9/file.txt", "nine\n");
	writeJson(join(dataDir, "workspace-config.json"), { "pdw-chat-9": { maxTurns: 3 }, notes: { maxTurns: 5 } });
	writeJson(join(dataDir, "settings.json"), { modelId: "big", chatInternet: { "9": { on: true }, "10": { on: false } } });

	const result = migrate(workspaceRoot, dataDir);

	assert.equal(result.foldedOverrides, 2);
	assert.equal(result.notice, true);
	assert.deepEqual(readJson(join(dataDir, "workspace-config.json")), {
		"chat-9": { maxTurns: 3, internet: true },
		notes: { maxTurns: 5, internet: false },
	});
	const settings = readJson(join(dataDir, "settings.json"));
	assert.equal("chatInternet" in settings, false, "chatInternet is removed entirely");
	assert.equal(settings.phase3FolderNotice, true);
	assert.equal(settings.modelId, "big", "other settings are preserved");
	// B4c flip: migrated map from backend; legacy file keeps its original entries.
	assert.deepEqual(backendFolders(dataDir), { "9": "chat-9", "10": "notes" });
	assert.deepEqual(readJson(join(dataDir, "chat-folders.json")), { "9": "pdw-chat-9", "10": "notes" }, "legacy chat-folders.json unchanged");
});

test("(d) a legacy root grant copies only to migrated folders; real-folder chats unchanged; root gone", () => {
	const { workspaceRoot, dataDir } = layout();
	writeJson(join(dataDir, "chat-folders.json"), { "11": "pdw-chat-11", "12": "notes" });
	put(workspaceRoot, "pdw-chat-11/file.txt", "eleven\n");
	writeJson(join(dataDir, "secret-grants.json"), {
		"": ["github_repo_token"],
		notes: ["existing"],
		unrelated: ["keep"],
	});

	const result = migrate(workspaceRoot, dataDir);

	assert.deepEqual(result.assigned, ["11"]);
	const grants = readJson(join(dataDir, "secret-grants.json"));
	assert.deepEqual(grants, {
		notes: ["existing"],
		unrelated: ["keep"],
		"chat-11": ["github_repo_token"],
	});
	assert.equal("" in grants, false, "the root grant entry is deleted");
	// B4c flip: migrated map from backend; legacy file keeps its original entries.
	assert.deepEqual(backendFolders(dataDir), { "11": "chat-11", "12": "notes" }, "the real-folder chat is unchanged");
	assert.deepEqual(readJson(join(dataDir, "chat-folders.json")), { "11": "pdw-chat-11", "12": "notes" }, "legacy chat-folders.json unchanged");
});

test("(e) a pdw workspace config (orchestrator/browser) moves to chat-<id> as scope/internet", () => {
	const { workspaceRoot, dataDir } = layout();
	writeJson(join(dataDir, "chat-folders.json"), { "13": "pdw-chat-13" });
	put(workspaceRoot, "pdw-chat-13/file.txt", "thirteen\n");
	writeJson(join(dataDir, "workspace-config.json"), { "pdw-chat-13": { orchestrator: true, browser: true, maxTurns: 7 } });

	const result = migrate(workspaceRoot, dataDir);

	assert.deepEqual(result.assigned, ["13"]);
	const configs = readJson(join(dataDir, "workspace-config.json"));
	assert.deepEqual(configs, { "chat-13": { maxTurns: 7, scope: "workspace", internet: true } });
	assert.equal("orchestrator" in configs["chat-13"], false);
	assert.equal("browser" in configs["chat-13"], false);
	assert.equal("pdw-chat-13" in configs, false);
});

test("(f) when both pdw and chat dirs exist, entries merge and collisions are preserved", () => {
	const { workspaceRoot, dataDir } = layout();
	writeJson(join(dataDir, "chat-folders.json"), { "14": "pdw-chat-14" });
	put(workspaceRoot, "pdw-chat-14/keep-pdw.txt", "pdw only\n");
	put(workspaceRoot, "pdw-chat-14/shared.txt", "from pdw\n");
	put(workspaceRoot, "pdw-chat-14/sub-pdw/n.txt", "nested pdw\n");
	put(workspaceRoot, "chat-14/shared.txt", "from chat\n");
	put(workspaceRoot, "chat-14/keep-chat.txt", "chat only\n");

	const result = migrate(workspaceRoot, dataDir);

	assert.deepEqual(result.assigned, ["14"]);
	assert.deepEqual(result.moved, ["14"]);
	assert.equal(readFileSync(join(workspaceRoot, "chat-14/shared.txt"), "utf8"), "from chat\n", "the target's file wins a collision");
	assert.equal(readFileSync(join(workspaceRoot, "chat-14/shared.txt.migrated-14"), "utf8"), "from pdw\n", "the source's colliding file is preserved");
	assert.equal(readFileSync(join(workspaceRoot, "chat-14/keep-pdw.txt"), "utf8"), "pdw only\n");
	assert.equal(readFileSync(join(workspaceRoot, "chat-14/keep-chat.txt"), "utf8"), "chat only\n");
	assert.equal(readFileSync(join(workspaceRoot, "chat-14/sub-pdw/n.txt"), "utf8"), "nested pdw\n");
	assert.equal(existsSync(join(workspaceRoot, "pdw-chat-14")), false, "the emptied private folder is removed");
});

// Card 2A: a run that rewrites leaves a .bak-phase3 copy of each of the four files with the exact
// original bytes, taken before the first write; a later rewriting run never overwrites them.
test(".bak-phase3 backups hold the original bytes of all four files and are never overwritten", () => {
	const { workspaceRoot, dataDir } = layout();
	put(workspaceRoot, "pdw-chat-21/file.txt", "twenty-one\n");
	const files = ["chat-folders.json", "workspace-config.json", "secret-grants.json", "settings.json"];
	writeJson(join(dataDir, "chat-folders.json"), { "21": "pdw-chat-21" });
	writeJson(join(dataDir, "workspace-config.json"), { "pdw-chat-21": { maxTurns: 3 } });
	writeJson(join(dataDir, "secret-grants.json"), { "": ["github_repo_token"] });
	writeJson(join(dataDir, "settings.json"), { modelId: "big", chatInternet: { "21": { on: true } } });
	const originals = new Map(files.map((f) => [f, readFileSync(join(dataDir, f), "utf8")]));

	migrate(workspaceRoot, dataDir);

	for (const f of files) {
		assert.equal(readFileSync(join(dataDir, f + ".bak-phase3"), "utf8"), originals.get(f), `${f}.bak-phase3 holds the pre-migration bytes`);
		// B4c flip: chat-folders.json is no longer rewritten by folder-migration (its backup still
		// holds the original raw bytes); the migrated map lives in the backend chatFolders kind.
		if (f === "chat-folders.json") assert.equal(readFileSync(join(dataDir, f), "utf8"), originals.get(f), "chat-folders.json itself is unchanged (B4c: backend-only persist)");
		else assert.notEqual(readFileSync(join(dataDir, f), "utf8"), originals.get(f), `${f} itself was rewritten`);
	}
	assert.deepEqual(backendFolders(dataDir), { "21": "chat-21" }, "migrated folder map persisted in backend, not the legacy file");

	// Mutate every original back into a shape a second run rewrites again; the backups must not move.
	writeJson(join(dataDir, "chat-folders.json"), { "21": "" });
	writeJson(join(dataDir, "workspace-config.json"), { "": { maxTurns: 9 } });
	writeJson(join(dataDir, "secret-grants.json"), { "": ["other_token"] });
	writeJson(join(dataDir, "settings.json"), { modelId: "small", chatInternet: { "21": { on: false } } });
	const secondRunOriginals = new Map(files.map((f) => [f, readFileSync(join(dataDir, f), "utf8")]));

	migrate(workspaceRoot, dataDir);

	for (const f of files) {
		// B4c flip: chat-folders.json stays at its second-run seeded bytes (DB wins, no rewrite).
		if (f === "chat-folders.json") assert.equal(readFileSync(join(dataDir, f), "utf8"), secondRunOriginals.get(f), "chat-folders.json unchanged by second run (B4c)");
		else assert.notEqual(readFileSync(join(dataDir, f), "utf8"), secondRunOriginals.get(f), `${f} was rewritten by the second run`);
		assert.equal(readFileSync(join(dataDir, f + ".bak-phase3"), "utf8"), originals.get(f), `${f}.bak-phase3 still holds the first run's original bytes`);
	}
	assert.deepEqual(backendFolders(dataDir), { "21": "chat-21" }, "backend chatFolders still holds the migrated map after second run");
});

test("a chat named only by push-allow.json is assigned its deterministic folder (no dir to move)", () => {
	const { workspaceRoot, dataDir } = layout();
	writeJson(join(dataDir, "push-allow.json"), { "15": true });

	const result = migrate(workspaceRoot, dataDir);

	assert.deepEqual(result.assigned, ["15"]);
	assert.deepEqual(result.moved, []);
	assert.equal(result.notice, true);
	// B4c flip: migrated map from backend; no legacy chat-folders.json is created.
	assert.deepEqual(backendFolders(dataDir), { "15": "chat-15" });
	assert.equal(existsSync(join(dataDir, "chat-folders.json")), false, "legacy chat-folders.json not created");
	assert.equal(existsSync(join(workspaceRoot, "chat-15")), false, "no folder is fabricated when there was no private folder");
});
