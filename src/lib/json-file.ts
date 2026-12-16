import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

// The one atomic JSON-file helper (tmp file + rename), so every store writes
// the same way. Validators and corrupt-file logging stay in the callers:
// readJsonFile only reports the outcome, and the writers only write.

export function readJsonFile(path: string): { status: "ok"; value: unknown } | { status: "missing" } | { status: "corrupt"; error: unknown } {
	try {
		return { status: "ok", value: JSON.parse(readFileSync(path, "utf8")) as unknown };
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return { status: "missing" };
		return { status: "corrupt", error };
	}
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
