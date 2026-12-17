import { chmodSync, closeSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

// The one atomic JSON-file helper (tmp file + rename), so every store writes
// the same way. readJsonFile only reports the outcome; readJsonObjectFile adds
// the shared corrupt-file policy (log once per path, keep a .bak-corrupt copy,
// start empty). NOTE: starting empty is only safe for stores whose empty value
// is benign; workspace configs must check readJsonFile status themselves and
// fail closed on corruption (see loadWorkspaceConfigs).

export function readJsonFile(path: string): { status: "ok"; value: unknown } | { status: "missing" } | { status: "corrupt"; error: unknown } {
	try {
		return { status: "ok", value: JSON.parse(readFileSync(path, "utf8")) as unknown };
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return { status: "missing" };
		return { status: "corrupt", error };
	}
}

/**
 * Copies `path` to `<path>.bak-corrupt` and returns true when a new copy was made. The backup is
 * created with mode 600 from the start (no readable window, and no post-copy chmod that could
 * fail and leave it readable). An existing backup from an earlier corruption is rotated to
 * `<path>.bak-corrupt.prev` first, so a later, different corruption still leaves evidence.
 * Never throws: preserving the evidence must not break the caller.
 */
export function backupCorruptOnce(path: string): boolean {
	const backup = path + ".bak-corrupt";
	let fd: number;
	try {
		fd = openSync(backup, "wx", 0o600);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "EEXIST") return false;
		try {
			renameSync(backup, backup + ".prev");
		} catch {
			return false;
		}
		try {
			fd = openSync(backup, "wx", 0o600);
		} catch {
			return false;
		}
	}
	try {
		writeFileSync(fd, readFileSync(path));
	} catch {
		try { closeSync(fd); } catch { /* ignore */ }
		return false;
	}
	try { closeSync(fd); } catch { /* ignore */ }
	return true;
}

const corruptReported = new Set<string>();

/**
 * Reads a JSON object file for the simple Record<string, unknown> stores (settings, workspace
 * configs, secret grants). Missing file -> {}. Corrupt JSON or a non-object top level -> log once
 * per path (never file contents), keep a `<path>.bak-corrupt` copy via backupCorruptOnce, and
 * return {} so the next save cannot silently destroy the unreadable original. Entry-level shape
 * validation stays in the callers.
 */
export function readJsonObjectFile(path: string, label: string): Record<string, unknown> {
	const result = readJsonFile(path);
	if (result.status === "missing") {
		corruptReported.delete(path);
		return {};
	}
	if (result.status === "ok" && result.value && typeof result.value === "object" && !Array.isArray(result.value)) {
		// The file parsed again (repaired since the last corruption): forget the earlier report
		// so a future corruption is logged and backed up afresh instead of staying silent.
		corruptReported.delete(path);
		return result.value as Record<string, unknown>;
	}
	const backedUp = backupCorruptOnce(path);
	if (!corruptReported.has(path)) {
		corruptReported.add(path);
		const why = result.status === "corrupt" ? `unreadable (${result.error instanceof Error ? result.error.message : String(result.error)})` : "does not contain a JSON object";
		console.error(`${label} is corrupt: ${why}; starting empty${backedUp ? ` (copy kept at ${path}.bak-corrupt)` : ""}.`);
	}
	return {};
}

export function writeFileAtomic(path: string, data: string | Uint8Array, opts?: { mode?: number; tmp?: string }): void {
	const tmp = opts?.tmp ?? `${path}.tmp`;
	// Mode at creation plus chmod after: the chmod defeats a stale tmp left by a crashed write.
	writeFileSync(tmp, data, opts?.mode !== undefined ? { mode: opts.mode } : undefined);
	if (opts?.mode !== undefined) chmodSync(tmp, opts.mode);
	renameSync(tmp, path);
}

export function writeJsonAtomic(path: string, value: unknown, opts?: { mode?: number; newline?: boolean; mkdir?: boolean }): void {
	if (opts?.mkdir) mkdirSync(dirname(path), { recursive: true });
	writeFileAtomic(path, JSON.stringify(value, null, 2) + (opts?.newline ? "\n" : ""), { mode: opts?.mode });
}
