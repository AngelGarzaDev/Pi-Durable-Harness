// One-time .bak-phase3 backup before a Phase 3 migration/secret import rewrites a file (docs/UPGRADING.md,
// "Restoring a .bak-phase3 backup"). Callers invoke this immediately before the first write of a run that
// will rewrite, never from the generic save* functions that routine UI saves use. Contents are never logged.
import { chmodSync, copyFileSync, constants } from "node:fs";

/**
 * Copies `path` to `<path>.bak-phase3` once and returns true. Returns false without overwriting when the
 * backup already exists (EEXIST — an earlier run's backup wins) or when there is nothing to preserve
 * (ENOENT — the file did not exist before the rewrite). Any other error throws, so the caller aborts the
 * rewrite rather than proceeds unprotected. The backup is chmodded 600 on a best-effort basis.
 */
export function backupOnce(path: string): boolean {
	const backup = path + ".bak-phase3";
	try {
		copyFileSync(path, backup, constants.COPYFILE_EXCL);
	} catch (error) {
		const code = (error as { code?: unknown }).code;
		if (code === "EEXIST" || code === "ENOENT") return false;
		throw error;
	}
	try {
		chmodSync(backup, 0o600);
	} catch {
		// Best-effort: the copy already exists; a chmod failure must not abort the migration.
	}
	return true;
}
