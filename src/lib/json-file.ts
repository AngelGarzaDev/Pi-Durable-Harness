import { chmodSync, constants, copyFileSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

// The one atomic JSON-file helper (tmp file + rename), so every store writes
// the same way. readJsonFile only reports the outcome; readJsonObjectFile adds
// the shared corrupt-file policy (log once per path, keep a .bak-corrupt copy,
// start empty) so a store can never silently overwrite an unreadable file.

export function readJsonFile(path: string): { status: "ok"; value: unknown } | { status: "missing" } | { status: "corrupt"; error: unknown } {
	try {
		return { status: "ok", value: JSON.parse(readFileSync(path, "utf8")) as unknown };
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return { status: "missing" };
		return { status: "corrupt", error };
	}
}

/**
 * Copies `path` to `<path>.bak-corrupt` once (mode 600, best effort) and returns true when a new
 * copy was made. Returns false when a copy already exists or the file is gone. Never overwrites an
 * earlier corrupt copy, and never throws: preserving the evidence must not break the caller.
 */
export function backupCorruptOnce(path: string): boolean {
	const backup = path + ".bak-corrupt";
	try {
		copyFileSync(path, backup, constants.COPYFILE_EXCL);
	} catch {
		return false;
	}
	try {
		chmodSync(backup, 0o600);
	} catch {
		// Best-effort: the copy already exists; a chmod failure must not abort the load.
	}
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
	if (result.status === "missing") return {};
	if (result.status === "ok" && result.value && typeof result.value === "object" && !Array.isArray(result.value)) {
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
