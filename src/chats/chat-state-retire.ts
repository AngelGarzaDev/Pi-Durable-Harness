// Arch B6a/B6b (docs/agents/PLAN.md B6) — legacy retirement for chat state.
// Wired in src/server.ts after migrateFolderlessChats, env-gated (B6b). This module verifies the SQLite migration before deleting the
// legacy sources, backs every source up, commits the retired:chatState meta
// as the commit point, then strips the 8 settings.json section keys and
// unlinks the legacy files. A later call with the retired meta present resumes
// the destructive step idempotently. retireChatStateLegacy never throws:
// unexpected errors are reported as { status: "aborted", reasons: [...] }.
import { constants, copyFileSync, existsSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { CHAT_STATE_KINDS, type ChatStateBackend } from "./chat-state-db.js";
import { LEGACY_FILES, cleanedForKind, wasMigratedInProcess } from "./chat-state-migration.js";
import { backupOnce } from "../lib/phase3-backup.js";
import { readSettingsFile, writeSettingsFile } from "./settings.js";

export type ChatStateRetireResult = { status: "off" | "done" | "resumed" | "aborted"; reasons?: string[] };

// The 8 settings.json section keys retired by B6 (the settings-backed kinds).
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

function errorCode(error: unknown): unknown {
	return (error as { code?: unknown }).code;
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

// Idempotent destructive step, also used to resume after the commit point:
// strip the 8 retired keys from settings.json (preserving every other key),
// then unlink each legacy file except settings.json itself, plus reviews.json.
// Missing files (ENOENT) are fine; any other error throws to the caller, whose
// never-throws wrapper reports it as aborted (a committed retire can resume).
function runDestructiveStep(dataDir: string): void {
	const settings = readSettingsFile(dataDir);
	if (RETIRED_SETTINGS_KEYS.some((key) => Object.prototype.hasOwnProperty.call(settings, key))) {
		const rest: Record<string, unknown> = { ...settings };
		for (const key of RETIRED_SETTINGS_KEYS) delete rest[key];
		writeSettingsFile(dataDir, rest);
	}
	const filesToUnlink = [...LEGACY_FILES.filter((file) => file !== "settings.json"), "reviews.json"];
	for (const file of filesToUnlink) {
		try {
			unlinkSync(join(dataDir, file));
		} catch (error) {
			if (errorCode(error) !== "ENOENT") throw error;
		}
	}
}

export function retireChatStateLegacy(dataDir: string, backend: ChatStateBackend, opts: { enabled: boolean }): ChatStateRetireResult {
	try {
		// (a) Resume: a previous enabled run already committed retired:chatState
		// (the commit point below). Finish the destructive step idempotently,
		// regardless of enabled.
		if (backend.getMeta("retired:chatState") !== undefined) {
			runDestructiveStep(dataDir);
			return { status: "resumed" };
		}

		// (b) Default off: inert until the caller enables retirement post-soak.
		if (!opts.enabled) return { status: "off" };

		// (c) Verify every kind migrated. Any missing meta aborts before backups
		// or any destructive write, so the legacy sources stay fully intact.
		const missingReasons: string[] = [];
		for (const kind of CHAT_STATE_KINDS) {
			if (backend.getMeta(`migrated:${kind}`) === undefined) missingReasons.push(`missing meta migrated:${kind} for kind ${kind}`);
		}
		if (missingReasons.length > 0) return { status: "aborted", reasons: missingReasons };

		// (d) Verify counts. STRICT tier (migrated:<kind>:count present AND this
		// process migrated this kind on this backend instance this boot): the DB
		// size must equal the migrated effective count — supersets allowed for
		// chatFolders/hiddenChats, whose DB rows legitimately grow after
		// migration (folder assignment, soft-hide tombstones) — and every
		// effective cleaned legacy entry must be present and JSON-equal in the
		// DB. Strict equality only holds that way: on a later post-soak boot the
		// DB has legitimately diverged (writes/deletes since migration), so a
		// new backend instance that did not migrate this boot is ADVISORY tier
		// (the retire env flag is the operator attestation): log and never abort. ADVISORY also applies to kinds
		// migrated before B6a (no count meta). Any strict failure aborts before
		// backups/commit.
		const settings = readSettingsFile(dataDir);
		const strictReasons: string[] = [];
		for (const kind of CHAT_STATE_KINDS) {
			const cleaned = cleanedForKind(kind, dataDir, settings);
			const eff = new Map<string, unknown>([...cleaned.entries].filter(([, value]) => value !== null));
			const db = backend.loadKind(kind);
			const countMeta = backend.getMeta(`migrated:${kind}:count`);
			if (countMeta === undefined || !wasMigratedInProcess(backend, kind)) {
				console.log(`chat-state-retire: kind=${kind} db=${db.size} legacy=${eff.size} (advisory)`);
				continue;
			}
			const expectedCount = Number(countMeta);
			const sizeOk = kind === "chatFolders" || kind === "hiddenChats" ? db.size >= expectedCount : db.size === expectedCount;
			if (!sizeOk) strictReasons.push(`count mismatch for kind ${kind}: db=${db.size} migrated:count=${countMeta}`);
			for (const [key, value] of eff) {
				if (!db.has(key)) {
					strictReasons.push(`missing entry for kind ${kind} key ${key}`);
				} else if (JSON.stringify(db.get(key)) !== JSON.stringify(value)) {
					strictReasons.push(`entry mismatch for kind ${kind} key ${key}`);
				}
			}
		}
		if (strictReasons.length > 0) return { status: "aborted", reasons: strictReasons };

		// (e) Backups: backupOnce every existing legacy source (LEGACY_FILES
		// includes settings.json) plus reviews.json, which migration never
		// backed up. backupOnce is COPYFILE_EXCL, so an earlier backup wins;
		// afterwards the .bak-phase3 must exist or we abort. Then a fresh
		// settings.json.bak-preretire (EXCL; EEXIST keeps the first preretire
		// copy, any other failure aborts).
		const backupFiles = [...LEGACY_FILES, "reviews.json"];
		for (const file of backupFiles) {
			const source = join(dataDir, file);
			if (!existsSync(source)) continue;
			backupOnce(source);
			if (!existsSync(source + ".bak-phase3")) {
				return { status: "aborted", reasons: [`backup missing for ${file} after backupOnce`] };
			}
		}
		const settingsPath = join(dataDir, "settings.json");
		if (existsSync(settingsPath)) {
			try {
				copyFileSync(settingsPath, settingsPath + ".bak-preretire", constants.COPYFILE_EXCL);
			} catch (error) {
				if (errorCode(error) !== "EEXIST") {
					return { status: "aborted", reasons: [`settings preretire backup failed: ${errorMessage(error)}`] };
				}
			}
		}

		// (f) Commit point: rows are already verified in the DB, so recording
		// retired:chatState in its own transaction is the point of no return.
		// From here, later boots resume via (a) instead of re-verifying.
		backend.transaction(() => {
			backend.setMeta("retired:chatState", "1");
		});

		// (g) Destructive step (shared with resume).
		runDestructiveStep(dataDir);
		return { status: "done" };
	} catch (error) {
		return { status: "aborted", reasons: [errorMessage(error)] };
	}
}
