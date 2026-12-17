// Start-up migration (Phase 3): retire the "" folder and the private pdw-chat-<id> folders.
//
// Every chat ends up with a real folder: a chat with no chosen folder (missing from chat-folders.json,
// mapped to "", or mapped to its own pdw-chat-<id>) is assigned the deterministic chat-<id> folder and
// its private folder's files are moved/merged into it. Per-chat internet overrides in settings.json
// ("chatInternet") fold into the folder's workspace-config internet switch, that key is removed, and
// a one-time phase3FolderNotice flag is set so the server can tell the person once (and clear it).
// Legacy "" secret grants are copied to the newly assigned folders only (see migrateRootGrants).
//
// The migration is idempotent and confined: candidate ids come from chat-folders.json, the
// chatInternet map, push-allow.json, schedules.json records, and pdw-chat-<id>/chat-<id> directories
// under the workspace root. Entries with path separators or ".." are refused, and symlinked
// directories are never followed or moved.
//
// Deployment note: the app container has no workspace mount, so in production the directory moves
// above silently do nothing (the paths simply do not exist there). `adoptIds` therefore also lists
// every numeric chat whose final folder is its chat-<id> folder — including chats already mapped in
// earlier runs, so a failed adopt retries on the next start — and the server asks the runner (which
// owns the workspace mount) to adopt each private folder; see runner/folder-adopt.ts.
import { existsSync, lstatSync, readdirSync, readFileSync, renameSync, rmdirSync, type Stats } from "node:fs";
import { join, resolve, sep } from "node:path";
import { FOLDER_RE, defaultFolderFor, saveChatFolders, type ChatFolders } from "./chat-folder.js";
import type { ChatStateBackend } from "../chats/chat-state-db.js";
import { sharedChatStateBackend } from "../chats/chat-state-shared.js";
import { loadSchedules } from "../chats/schedule.js";
import { backupOnce } from "../lib/phase3-backup.js";
import { grantsFile, loadGrants, migrateRootGrants, saveGrants } from "../secrets/secret-grants.js";
import { readSettingsFile, writeSettingsFile } from "../chats/settings.js";
import { cleanConfig, loadWorkspaceConfigs, saveWorkspaceConfigs, type WorkspaceConfigs } from "./workspace-config.js";

export type FolderMigrationResult = {
	// Chat ids newly assigned a folder in this run.
	assigned: string[];
	// Chat ids whose pdw-chat-<id> directory was moved into, or merged into, their new folder.
	moved: string[];
	// Numeric chat ids whose final folder is chat-<id>: the server asks the runner to adopt each
	// pdw-chat-<id> folder (the app has no workspace mount in deployment). Includes pre-existing
	// mappings so an adopt that failed on an earlier start retries.
	adoptIds: string[];
	// How many chatInternet overrides were folded into workspace-config internet switches.
	foldedOverrides: number;
	// True when anything changed that the person should be told about once (see phase3FolderNotice).
	notice: boolean;
};

const PDW_RE = /^pdw-chat-(\d+)$/;
const UNFILED_OR_PDW_RE = /^(?:pdw-chat|chat)-(\d+)$/;

function readJsonObject(path: string): Record<string, unknown> {
	try {
		const raw = JSON.parse(readFileSync(path, "utf8")) as unknown;
		return raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
	} catch {
		return {};
	}
}

// A name safe to use as a single new folder under the workspace root: no separators, no "..".
function isSafeFolderName(name: unknown): name is string {
	return typeof name === "string" && name !== "" && !name.includes("/") && !name.includes("\\") && !name.includes("..") && FOLDER_RE.test(name);
}

function isSingleSegmentFolder(name: unknown): name is string {
	return typeof name === "string" && name !== "" && !name.includes("/") && !name.includes("\\") && FOLDER_RE.test(name);
}

// Resolves `name` inside `root`, or undefined when it would escape (or is not a safe single name).
function safeJoin(root: string, name: string): string | undefined {
	if (!isSafeFolderName(name)) return undefined;
	const resolvedRoot = resolve(root);
	const resolved = resolve(resolvedRoot, name);
	return resolved === resolvedRoot || resolved.startsWith(resolvedRoot + sep) ? resolved : undefined;
}

function lstatOrUndefined(path: string): Stats | undefined {
	try {
		return lstatSync(path);
	} catch {
		return undefined;
	}
}

function isPlainDirectory(stat: Stats | undefined): boolean {
	return stat !== undefined && stat.isDirectory() && !stat.isSymbolicLink();
}

// Numeric ids first (ascending, by length then lexically so very long ids stay exact), then the rest.
function sortIds(ids: Iterable<string>): string[] {
	return [...ids].sort((a, b) => {
		const aNum = /^\d+$/.test(a);
		const bNum = /^\d+$/.test(b);
		if (aNum && bNum) return a.length - b.length || (a < b ? -1 : a > b ? 1 : 0);
		if (aNum) return -1;
		if (bNum) return 1;
		return a < b ? -1 : a > b ? 1 : 0;
	});
}

export function migrateFolderlessChats({ workspaceRoot, dataDir, backend }: { workspaceRoot: string; dataDir: string; backend?: ChatStateBackend }): FolderMigrationResult {
	// Arch B4c Option B: resolve (and, when defaulted, open+migrate) the backend BEFORE any
	// write below, so the sealed chatFolders kind is a candidate source. Call-time only.
	const b = backend ?? sharedChatStateBackend(dataDir);
	const rawFolders = readJsonObject(join(dataDir, "chat-folders.json"));
	// RAW legacy candidates survive cleaning (a sole-source pdw-chat-<id>/"" chat would be lost
	// from the cleaned seed); DB entries win per-id over the raw file.
	const dbFolders: Record<string, unknown> = Object.fromEntries(b.loadKind("chatFolders"));
	const mergedFolders: Record<string, unknown> = { ...rawFolders, ...dbFolders };
	const settings = readSettingsFile(dataDir);
	const hasChatInternet = Object.prototype.hasOwnProperty.call(settings, "chatInternet");
	const chatInternetRaw =
		settings.chatInternet && typeof settings.chatInternet === "object" && !Array.isArray(settings.chatInternet)
			? (settings.chatInternet as Record<string, unknown>)
			: {};
	const overrides = new Map<string, boolean>();
	for (const [id, value] of Object.entries(chatInternetRaw)) {
		if (value && typeof value === "object" && !Array.isArray(value) && typeof (value as { on?: unknown }).on === "boolean") {
			overrides.set(id, (value as { on: boolean }).on);
		}
	}
	const pushAllowRaw = readJsonObject(join(dataDir, "push-allow.json"));

	// Candidate chat ids: every store that names chats, plus ids derived from existing workspace dirs.
	const candidates = new Set<string>();
	const addCandidate = (id: unknown): void => {
		if (typeof id === "string" && id !== "") candidates.add(id);
	};
	for (const id of Object.keys(mergedFolders)) addCandidate(id);
	for (const id of Object.keys(chatInternetRaw)) addCandidate(id);
	for (const id of Object.keys(pushAllowRaw)) addCandidate(id);
	for (const record of loadSchedules(dataDir)) addCandidate(record.chatId);
	try {
		for (const entry of readdirSync(workspaceRoot)) {
			const match = UNFILED_OR_PDW_RE.exec(entry);
			if (!match) continue;
			const path = safeJoin(workspaceRoot, entry);
			// Only real directories count (never a symlink, never a plain file with a folder-like name).
			if (path && isPlainDirectory(lstatOrUndefined(path))) addCandidate(match[1]);
		}
	} catch {
		// No workspace directory yet: the map/settings stores above still drive the migration.
	}

	// The folder map after migration, starting from entries that are already real folders.
	// "" keys/values, invalid values and pdw-chat-<digits> values are dropped here; an own
	// pdw-chat-<id> entry is then re-assigned deterministically below, while a pdw-chat-<other>
	// entry is dropped for good (its chat falls back to the deterministic default at runtime).
	const finalMap: ChatFolders = {};
	const droppedMismatch = new Set<string>();
	let foldersChanged = false;
	for (const [id, value] of Object.entries(mergedFolders)) {
		if (id === "") {
			foldersChanged = true;
			continue;
		}
		if (typeof value !== "string" || value === "") {
			foldersChanged = true;
			continue;
		}
		const pdw = PDW_RE.exec(value);
		if (pdw) {
			foldersChanged = true;
			if (pdw[1] !== id) droppedMismatch.add(id);
			continue;
		}
		if (!FOLDER_RE.test(value)) {
			foldersChanged = true;
			continue;
		}
		finalMap[id] = value;
	}

	// Assign a deterministic folder to every candidate with no real folder, moving/merging its
	// private folder's files when that folder exists as a plain directory.
	const assigned: string[] = [];
	const moved: string[] = [];
	const newlyAssignedFolders: string[] = [];
	for (const id of sortIds(candidates)) {
		if (droppedMismatch.has(id) || finalMap[id] !== undefined) continue;
		const target = defaultFolderFor(id);
		if (!isSafeFolderName(target)) continue;
		finalMap[id] = target;
		assigned.push(id);
		newlyAssignedFolders.push(target);
		foldersChanged = true;

		if (!/^\d+$/.test(id)) continue; // only numeric ids ever had a pdw-chat-<id> folder
		const sourcePath = safeJoin(workspaceRoot, `pdw-chat-${id}`);
		const targetPath = safeJoin(workspaceRoot, target);
		if (!sourcePath || !targetPath) continue;
		if (!isPlainDirectory(lstatOrUndefined(sourcePath))) continue; // missing, a file, or a symlink: skip
		const targetStat = lstatOrUndefined(targetPath);
		if (!targetStat) {
			renameSync(sourcePath, targetPath);
			moved.push(id);
			continue;
		}
		if (!isPlainDirectory(targetStat)) continue; // target is a file or a symlink: never merge through it
		let children: string[] = [];
		try {
			children = readdirSync(sourcePath);
		} catch {
			continue;
		}
		let mergedAny = false;
		for (const child of children) {
			if (child === "" || child.includes("/") || child.includes("\\")) continue;
			const from = join(sourcePath, child);
			let to = join(targetPath, child);
			if (lstatOrUndefined(to)) {
				// Collision: keep the target's entry, preserve the source's alongside it.
				to = join(targetPath, `${child}.migrated-${id}`);
				let n = 2;
				while (lstatOrUndefined(to)) to = join(targetPath, `${child}.migrated-${id}-${n++}`);
			}
			renameSync(from, to);
			mergedAny = true;
		}
		try {
			if (readdirSync(sourcePath).length === 0) rmdirSync(sourcePath);
		} catch {
			// Source left in place (not empty, or already gone): nothing more to do.
		}
		if (mergedAny || !lstatOrUndefined(sourcePath)) moved.push(id);
	}

	// Workspace configs: drop the "" key, move any pdw-chat-<id> key to chat-<id> (legacy fields are
	// already folded to scope/internet by loadWorkspaceConfigs/cleanConfig), then fold each
	// chatInternet override into its chat's folder config, the override winning on internet.
	const configs: WorkspaceConfigs = loadWorkspaceConfigs(dataDir);
	let configsChanged = false;
	if (Object.prototype.hasOwnProperty.call(configs, "")) {
		delete configs[""];
		configsChanged = true;
	}
	for (const key of Object.keys(configs)) {
		const pdw = PDW_RE.exec(key);
		if (!pdw) continue;
		const target = `chat-${pdw[1]}`;
		const pdwConfig = configs[key];
		delete configs[key];
		configsChanged = true;
		configs[target] = configs[target] ? (cleanConfig({ ...configs[target], ...pdwConfig }) ?? { ...configs[target], ...pdwConfig }) : pdwConfig;
	}
	let foldedOverrides = 0;
	for (const id of sortIds(overrides.keys())) {
		const on = overrides.get(id)!;
		let folder: string | undefined;
		if (isSingleSegmentFolder(finalMap[id])) folder = finalMap[id];
		else if (isSafeFolderName(defaultFolderFor(id))) folder = defaultFolderFor(id);
		if (!folder) continue;
		const base = configs[folder] ?? {};
		configs[folder] = cleanConfig({ ...base, internet: on }) ?? { internet: on };
		configsChanged = true;
		foldedOverrides++;
	}

	// Secret grants: copy a legacy "" root grant to the folders assigned in this run only, then delete "".
	const grants = loadGrants(dataDir);
	const hadRootGrant = Object.prototype.hasOwnProperty.call(grants, "");
	const grantsWillRewrite = hadRootGrant && existsSync(grantsFile(dataDir));

	const notice = foldedOverrides > 0 || assigned.length > 0 || moved.length > 0 || hadRootGrant;

	// settings.json: remove chatInternet entirely, and set the one-time notice flag (never clear it).
	// Computed here, before the first write, so one rewrite decision covers every file below.
	const nextSettings: Record<string, unknown> = { ...settings };
	let settingsChanged = false;
	if (hasChatInternet) {
		delete nextSettings.chatInternet;
		settingsChanged = true;
	}
	if (notice && nextSettings.phase3FolderNotice !== true) {
		nextSettings.phase3FolderNotice = true;
		settingsChanged = true;
	}

	// .bak-phase3 backups (src/lib/phase3-backup.ts, docs/UPGRADING.md): only when this run will rewrite
	// at least one of the four files, and all four before the first write — never in the generic save*
	// functions, which routine UI saves also use. A backup error other than exists/missing throws and
	// aborts the rewrites rather than proceeding unprotected.
	if (grantsWillRewrite || foldersChanged || configsChanged || settingsChanged) {
		backupOnce(join(dataDir, "chat-folders.json"));
		backupOnce(join(dataDir, "workspace-config.json"));
		backupOnce(grantsFile(dataDir));
		backupOnce(join(dataDir, "settings.json"));
	}

	if (grantsWillRewrite) saveGrants(dataDir, migrateRootGrants(grants, newlyAssignedFolders));
	// B4c: persist via the backend only; the legacy chat-folders.json is never written here.
	if (foldersChanged) saveChatFolders(dataDir, finalMap, b);
	if (configsChanged) {
		try {
			saveWorkspaceConfigs(dataDir, configs);
		} catch (error) {
			// Corrupt workspace-config.json: startup migration must not die; the save is refused
			// until the file is repaired (loads fail closed meanwhile).
			console.error("folder migration: workspace configs not saved:", error);
		}
	}
	if (settingsChanged) writeSettingsFile(dataDir, nextSettings);

	const adoptIds = sortIds(Object.entries(finalMap).filter(([id, folder]) => /^\d+$/.test(id) && folder === `chat-${id}`).map(([id]) => id));

	return { assigned, moved, adoptIds, foldedOverrides, notice };
}
