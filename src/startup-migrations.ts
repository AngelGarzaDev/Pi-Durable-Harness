// Arch F PR5-2: durable run record for startup migrations (CONSISTENCY:133):
// which one-off startup steps have completed, persisted as
// DATA_DIR/migrations.json {name: ISO timestamp}. Recorded only AFTER a step
// succeeds. Fail-open everywhere: a missing/corrupt record loads as {}, so
// idempotent steps simply rerun; a failed record write is logged and
// swallowed — bookkeeping must never brick startup. Steps register here with
// per-step modes decided in PLAN PR5-2 (record-only every-boot vs run-once);
// retry-by-design steps (folder adopt) are deliberately not registered.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export type MigrationRecord = Record<string, string>;

const recordPath = (dataDir: string): string => join(dataDir, "migrations.json");

export function loadMigrationRecord(dataDir: string): MigrationRecord {
	try {
		const parsed = JSON.parse(readFileSync(recordPath(dataDir), "utf8")) as unknown;
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
		const out: MigrationRecord = {};
		for (const [name, value] of Object.entries(parsed)) if (typeof value === "string") out[name] = value;
		return out;
	} catch {
		return {};
	}
}

function saveMigrationRecord(dataDir: string, record: MigrationRecord): void {
	mkdirSync(dataDir, { recursive: true });
	const target = recordPath(dataDir);
	const tmp = `${target}.tmp-${process.pid}`;
	writeFileSync(tmp, `${JSON.stringify(record, null, 2)}\n`, "utf8");
	renameSync(tmp, target);
}

// Records that `name` completed just now. Never throws: a save failure is
// logged and the step's completion stands (it reruns next boot if idempotent).
export function recordMigrationRun(dataDir: string, name: string): void {
	try {
		const record = loadMigrationRecord(dataDir);
		record[name] = new Date().toISOString();
		saveMigrationRecord(dataDir, record);
	} catch (error) {
		console.log(`migrations: could not record ${name} (${error instanceof Error ? error.message : String(error)}); continuing`);
	}
}

// Run-once mode: if `name` is already recorded, skip `run` and return
// undefined. Otherwise run it, record success, and return its result. A
// throwing run records nothing and propagates.
export function runOnceMigration<T>(dataDir: string, name: string, run: () => T): T | undefined {
	if (loadMigrationRecord(dataDir)[name]) return undefined;
	const result = run();
	recordMigrationRun(dataDir, name);
	return result;
}
