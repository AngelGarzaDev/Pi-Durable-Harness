import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { loadMigrationRecord, recordMigrationRun, runOnceMigration } from "../src/startup-migrations.js";

function tempDir(t: { after: (fn: () => void) => void }): string {
	const dir = mkdtempSync(join(tmpdir(), "pdw-startup-migrations-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	return dir;
}

test("recordMigrationRun round-trips through migrations.json and keeps earlier entries", (t) => {
	const dir = tempDir(t);
	assert.deepEqual(loadMigrationRecord(dir), {}, "missing record loads as {}");
	recordMigrationRun(dir, "alpha");
	const first = loadMigrationRecord(dir);
	assert.equal(typeof first.alpha, "string");
	assert.ok(!Number.isNaN(Date.parse(first.alpha!)), "recorded value is an ISO timestamp");
	recordMigrationRun(dir, "beta");
	const both = loadMigrationRecord(dir);
	assert.equal(both.alpha, first.alpha, "earlier entry retained");
	assert.equal(typeof both.beta, "string");
	const onDisk = JSON.parse(readFileSync(join(dir, "migrations.json"), "utf8")) as Record<string, unknown>;
	assert.equal(onDisk.alpha, first.alpha, "record is persisted in DATA_DIR/migrations.json");
});

test("runOnceMigration runs and records first, then skips without running", (t) => {
	const dir = tempDir(t);
	let calls = 0;
	const run = () => { calls++; return "done"; };
	assert.equal(runOnceMigration(dir, "step", run), "done");
	assert.equal(calls, 1);
	assert.equal(typeof loadMigrationRecord(dir).step, "string", "success recorded");
	assert.equal(runOnceMigration(dir, "step", run), undefined, "recorded step is skipped");
	assert.equal(calls, 1, "run was not called again");
});

test("runOnceMigration records nothing when the step throws (error propagates)", (t) => {
	const dir = tempDir(t);
	const boom = new Error("boom");
	assert.throws(() => runOnceMigration(dir, "bad", () => { throw boom; }), (e: unknown) => e === boom);
	assert.equal(loadMigrationRecord(dir).bad, undefined, "failed step is not recorded");
	// And it can run again afterwards.
	assert.equal(runOnceMigration(dir, "bad", () => "recovered"), "recovered");
});

test("a corrupt migrations.json loads as {} and steps rerun (fail-open)", (t) => {
	const dir = tempDir(t);
	writeFileSync(join(dir, "migrations.json"), "not json{{", "utf8");
	assert.deepEqual(loadMigrationRecord(dir), {});
	let calls = 0;
	assert.equal(runOnceMigration(dir, "step", () => { calls++; return 1; }), 1);
	assert.equal(calls, 1, "step reruns when the record is unreadable");
	assert.equal(typeof loadMigrationRecord(dir).step, "string", "record rewritten cleanly");
	// Non-object JSON and non-string values are also treated as no record.
	writeFileSync(join(dir, "migrations.json"), JSON.stringify(["x"]), "utf8");
	assert.deepEqual(loadMigrationRecord(dir), {});
	writeFileSync(join(dir, "migrations.json"), JSON.stringify({ a: 5, b: "ok" }), "utf8");
	assert.deepEqual(loadMigrationRecord(dir), { b: "ok" }, "non-string entries dropped");
});

test("an unwritable record never throws: the step still runs and returns its result", (t) => {
	const dir = tempDir(t);
	mkdirSync(join(dir, "migrations.json")); // a directory where the file belongs: rename must fail
	let calls = 0;
	const result = runOnceMigration(dir, "step", () => { calls++; return "value"; });
	assert.equal(result, "value");
	assert.equal(calls, 1);
	recordMigrationRun(dir, "other"); // must not throw either
	assert.deepEqual(loadMigrationRecord(dir), {}, "nothing readable was recorded");
	assert.deepEqual(readdirSync(dir).filter((f) => f.includes(".tmp-")), [], "failed rename leaves no tmp leftover");
});

test("runOnceMigration with isComplete: an incomplete result is returned but NOT recorded (retryable)", (t) => {
	const dir = tempDir(t);
	let calls = 0;
	const incomplete = () => { calls++; return { done: false }; };
	assert.deepEqual(runOnceMigration(dir, "maybe", incomplete, (r) => r.done), { done: false });
	assert.equal(loadMigrationRecord(dir).maybe, undefined, "incomplete result is not recorded");
	assert.deepEqual(runOnceMigration(dir, "maybe", incomplete, (r) => r.done), { done: false });
	assert.equal(calls, 2, "incomplete step reruns next time");
	assert.deepEqual(runOnceMigration(dir, "maybe", () => ({ done: true }), (r) => r.done), { done: true });
	assert.equal(typeof loadMigrationRecord(dir).maybe, "string", "completed result is recorded");
	assert.equal(runOnceMigration(dir, "maybe", incomplete, (r) => r.done), undefined, "recorded step now skips");
});
