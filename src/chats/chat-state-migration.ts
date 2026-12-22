// Arch B2 (docs/agents/PLAN.md) — legacy-to-SQLite migration importer for per-chat state.
// Importer only: legacy files/keys are read (via the canonical loaders) and backed up,
// never modified or removed. Retirement is B6.
//
// Per kind, in CHAT_STATE_KINDS order: if meta "migrated:<kind>" is already present the
// kind is skipped entirely (DB wins — the crash-resume/idempotency rule). Otherwise the
// cleaned legacy entries and that meta are written in ONE backend.transaction(), so rows
// and meta commit or roll back together; a crash before commit leaves the kind
// un-migrated and a rerun retries it, a crash after commit is skipped on rerun.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CHAT_STATE_KINDS, type ChatStateBackend, type ChatStateKind } from "./chat-state-db.js";
import { loadTitlesLegacy } from "./chats.js";
import { loadChatInstructionsLegacy } from "./chat-instructions.js";
import { loadHiddenChatsLegacy } from "./hidden-chats.js";
import { loadChatActivityLegacy } from "./chat-activity.js";
import { loadSubagentParentsLegacy } from "./subagent-parents.js";
import { loadChatFoldersLegacy } from "../folders/chat-folder.js";
import { loadVoiceChatsLegacy } from "./voice-chats.js";
import { backupOnce } from "../lib/phase3-backup.js";
import { readSettingsFile } from "./settings.js";

// Every legacy source, backed up once before anything is migrated. backupOnce copies to
// <path>.bak-phase3 with COPYFILE_EXCL and returns false when the backup already exists
// (EEXIST) or the source is absent (ENOENT); both are fine here, not errors.
export const LEGACY_FILES = [
	"settings.json",
	"chats.json",
	"chat-instructions.json",
	"hidden-chats.json",
	"chat-activity.json",
	"subagent-parents.json",
	"chat-folders.json",
	"voice-chats.json",
] as const;

// Kinds actually migrated by this process on each backend instance (Arch B6b):
// recorded only after a kind's transaction commits, never for skipped kinds.
// The B6 retire strict tier keys off this — strict count equality can only
// hold for a kind this very instance migrated this boot.
const migratedInProcess = new WeakMap<ChatStateBackend, Set<ChatStateKind>>();

export function wasMigratedInProcess(backend: ChatStateBackend, kind: ChatStateKind): boolean {
	return migratedInProcess.get(backend)?.has(kind) === true;
}

export interface ChatStateMigrationSummary {
	// Rows inserted per kind this run (0 for skipped kinds).
	migrated: Record<ChatStateKind, number>;
	// Kinds skipped because meta "migrated:<kind>" was already present, in CHAT_STATE_KINDS order.
	skipped: ChatStateKind[];
	// Dropped legacy entries per kind (0 for skipped kinds, and 0 where not countable — see below).
	dropped: Record<ChatStateKind, number>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

// Raw entry count for dropped calculations: object key count, or array length. Anything
// else (missing file, unparseable JSON, a scalar where a collection was expected) has no
// countable entries, so dropped stays 0 for that kind.
function rawEntryCount(raw: unknown): number | undefined {
	if (isRecord(raw)) return Object.keys(raw).length;
	if (Array.isArray(raw)) return raw.length;
	return undefined;
}

function droppedCount(raw: unknown, cleanedSize: number): number {
	const rawCount = rawEntryCount(raw);
	return rawCount === undefined ? 0 : Math.max(0, rawCount - cleanedSize);
}

// Raw parsed legacy value, used ONLY to count dropped entries against the loader output.
// Any read/parse failure gives undefined (not countable), mirroring the loaders'
// missing-or-corrupt-loads-as-empty behaviour.
function readRawJson(path: string): unknown {
	try {
		return JSON.parse(readFileSync(path, "utf8")) as unknown;
	} catch {
		return undefined;
	}
}

// The settings.json sections: the owning classes' all() reads the section as-is when it
// is a plain object and {} otherwise (missing or non-object section). Two classes clean
// their entries in all(): ExplicitStopSettings and CodemodeNarrowedSettings keep only
// value === true. The other six keep entries verbatim — their getters validate per
// entry at read time, so migrating the raw entry preserves legacy behaviour exactly.
function settingsEntries(kind: ChatStateKind, settings: Record<string, unknown>): Map<string, unknown> {
	const raw = settings[kind];
	if (!isRecord(raw)) return new Map<string, unknown>();
	const entries = Object.entries(raw);
	if (kind === "explicitStops" || kind === "codemodeNarrowed") {
		return new Map<string, unknown>(entries.filter(([, value]) => value === true));
	}
	return new Map<string, unknown>(entries);
}

interface CleanedKind {
	entries: Map<string, unknown>;
	dropped: number;
}

// Cleaned legacy entries for one kind, from its canonical loader (the existing loaders
// ARE the cleaning rules — this importer does not invent new ones), plus the dropped
// count computed as raw entry count minus cleaned entry count where countable.
export function cleanedForKind(kind: ChatStateKind, dataDir: string, settings: Record<string, unknown>): CleanedKind {
	switch (kind) {
		case "reviews": {
			// settings is the readSettingsFile(dataDir) snapshot taken by migrateChatState.
			// When the reviews section is defined (any value, incl. null) the settings
			// section migrates exactly as before. Only when it is undefined do we mirror
			// ReviewSettings.migrateFromReviewsFile (src/agent/review.ts:66-77): numeric ids in
			// reviews.json become { on: true } entries, and a missing/corrupt/non-array
			// reviews.json seeds empty. Dropped counts the raw reviews.json entries
			// (array length, or object key count) minus the seeded entries, like the
			// other file-backed kinds; unparseable/missing is not countable, so 0.
			if (settings.reviews !== undefined) {
				const entries = settingsEntries(kind, settings);
				return { entries, dropped: droppedCount(settings[kind], entries.size) };
			}
			const raw = readRawJson(join(dataDir, "reviews.json"));
			const entries = new Map<string, unknown>();
			if (Array.isArray(raw)) {
				for (const id of raw) if (typeof id === "number") entries.set(String(id), { on: true });
			}
			return { entries, dropped: droppedCount(raw, entries.size) };
		}
		// The other 7 kinds that live as section objects inside settings.json (readSettingsFile).
		case "chatModels":
		case "thinking":
		case "keepGoing":
		case "billionContext":
		case "delegates":
		case "explicitStops":
		case "codemodeNarrowed": {
			const entries = settingsEntries(kind, settings);
			return { entries, dropped: droppedCount(settings[kind], entries.size) };
		}
		case "titles": {
			const entries = new Map<string, unknown>(Object.entries(loadTitlesLegacy(dataDir)));
			return { entries, dropped: droppedCount(readRawJson(join(dataDir, "chats.json")), entries.size) };
		}
		case "chatInstructions": {
			const entries = new Map<string, unknown>(Object.entries(loadChatInstructionsLegacy(dataDir)));
			return { entries, dropped: droppedCount(readRawJson(join(dataDir, "chat-instructions.json")), entries.size) };
		}
		case "hiddenChats": {
			const entries = new Map<string, unknown>([...loadHiddenChatsLegacy(dataDir)].map((chatId) => [chatId, true] as [string, unknown]));
			return { entries, dropped: droppedCount(readRawJson(join(dataDir, "hidden-chats.json")), entries.size) };
		}
		case "chatActivity": {
			const entries = new Map<string, unknown>(Object.entries(loadChatActivityLegacy(dataDir)));
			return { entries, dropped: droppedCount(readRawJson(join(dataDir, "chat-activity.json")), entries.size) };
		}
		case "subagentParents": {
			const entries = new Map<string, unknown>(Object.entries(loadSubagentParentsLegacy(dataDir)));
			return { entries, dropped: droppedCount(readRawJson(join(dataDir, "subagent-parents.json")), entries.size) };
		}
		case "chatFolders": {
			const entries = new Map<string, unknown>(Object.entries(loadChatFoldersLegacy(dataDir)));
			return { entries, dropped: droppedCount(readRawJson(join(dataDir, "chat-folders.json")), entries.size) };
		}
		// delegateBudgets has no legacy source: budget records are born in the DB (written at delegate spawn).
		case "delegateBudgets":
			return { entries: new Map(), dropped: 0 };
		case "voiceChats": {
			const entries = new Map<string, unknown>(Object.entries(loadVoiceChatsLegacy(join(dataDir, "voice-chats.json"))));
			return { entries, dropped: droppedCount(readRawJson(join(dataDir, "voice-chats.json")), entries.size) };
		}
	}
}

export function migrateChatState(dataDir: string, backend: ChatStateBackend): ChatStateMigrationSummary {
	// Back up every legacy source that exists, before migrating anything. A false return
	// (already backed up, or absent) is fine; other backup errors throw and abort.
	for (const file of LEGACY_FILES) backupOnce(join(dataDir, file));

	const settings = readSettingsFile(dataDir);
	const migrated = {} as Record<ChatStateKind, number>;
	const dropped = {} as Record<ChatStateKind, number>;
	for (const kind of CHAT_STATE_KINDS) {
		migrated[kind] = 0;
		dropped[kind] = 0;
	}
	const skipped: ChatStateKind[] = [];

	for (const kind of CHAT_STATE_KINDS) {
		const metaKey = "migrated:" + kind;
		if (backend.getMeta(metaKey) !== undefined) {
			skipped.push(kind);
			console.log("chat-state-migration: kind=" + kind + " skipped (already migrated)");
			continue;
		}
		// A kind whose legacy source is corrupt migrates as empty, never throws: every
		// loader already loads garbage as empty, and this guard keeps an unexpected
		// loader failure from aborting the remaining kinds. The failure is logged
		// before committing empty+meta so an unexpected throw is never silent.
		let cleaned: CleanedKind;
		try {
			cleaned = cleanedForKind(kind, dataDir, settings);
		} catch (error) {
			console.log("chat-state-migration: kind=" + kind + " loader failed, migrating empty: " + String(error));
			cleaned = { entries: new Map<string, unknown>(), dropped: 0 };
		}
		// Rows + meta commit or roll back together. The count meta records the effective
		// row count (entries with value !== null; a null put deletes instead of inserting)
		// for Arch B6 retirement verification. Skipped kinds above get no count meta.
		const effectiveSize = [...cleaned.entries.values()].filter((value) => value !== null).length;
		backend.transaction(() => {
			for (const [key, value] of cleaned.entries) backend.put(kind, key, value);
			backend.setMeta(metaKey, "1");
			backend.setMeta(`migrated:${kind}:count`, String(effectiveSize));
		});
		// Record only after the transaction returns successfully (never inside
		// the callback, never for skipped kinds above).
		let kinds = migratedInProcess.get(backend);
		if (kinds === undefined) {
			kinds = new Set<ChatStateKind>();
			migratedInProcess.set(backend, kinds);
		}
		kinds.add(kind);
		migrated[kind] = cleaned.entries.size;
		dropped[kind] = cleaned.dropped;
		console.log("chat-state-migration: kind=" + kind + " rows=" + cleaned.entries.size + " dropped=" + cleaned.dropped);
	}

	return { migrated, skipped, dropped };
}
