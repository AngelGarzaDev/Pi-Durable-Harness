// Arch F1: ClientMessage (and ScheduleTiming, which its schedule-add variant carries) live once
// in shared/protocol.ts (zero imports, no src/ dependency). src/server.ts imports the type only;
// src/schedule.ts imports + re-exports ScheduleTiming so existing importers keep working.
// The pre-move union had 65 members; the 'build' variant is excluded (a server reply, F2
// ServerMessage will carry it), leaving 64 client discriminants. Source pin only - wire behaviour
// is covered by the WS suites.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const protocol = readFileSync(join(root, "shared", "protocol.ts"), "utf8");
const server = readFileSync(join(root, "src", "server.ts"), "utf8");
const schedule = readFileSync(join(root, "src", "schedule.ts"), "utf8");

// Slice the ClientMessage block: from its export to the next top-level export (or EOF).
const start = protocol.indexOf("export type ClientMessage");
assert.ok(start >= 0, "shared/protocol.ts must export type ClientMessage");
const nextExport = protocol.indexOf("\n\nexport ", start + 1);
const block = (nextExport >= 0 ? protocol.slice(start, nextExport) : protocol.slice(start)).trimEnd();
const discriminants = [...block.matchAll(/type:\s*"([^"]+)"/g)].map((m) => m[1]);

test("protocol: ClientMessage has exactly 64 unique client discriminants, folder-move included", () => {
	assert.equal(discriminants.length, 64, "expected 64 discriminants, got " + discriminants.length + ": " + discriminants.join(", "));
	assert.equal(new Set(discriminants).size, discriminants.length, "ClientMessage discriminants must be unique");
	assert.ok(discriminants.includes("folder-move"), "folder-move stays in ClientMessage (compat-accepted)");
	assert.ok(discriminants.includes("schedule-add"), "schedule-add carries ScheduleTiming");
	assert.ok(block.endsWith(";"), "ClientMessage block ends with its terminating semicolon");
});

test("protocol: no client build variant, but build-status is present", () => {
	// Exact-quote regex: "build" must not match inside "build-status".
	assert.ok(!discriminants.includes("build"), "the server-reply build variant must not be a ClientMessage");
	assert.ok(!/type:\s*"build"/.test(block), "no exact build variant in the ClientMessage block");
	assert.ok(discriminants.includes("build-status"), "build-status (sent by public/) stays a ClientMessage");
	assert.match(block, /type:\s*"build-status"/);
});

test("protocol: shared/protocol.ts is zero-import and exports only ClientMessage + ScheduleTiming (F1)", () => {
	assert.ok(!/^\s*import\s/m.test(protocol), "shared/protocol.ts must import nothing");
	assert.ok(!protocol.includes("../src/"), "shared/protocol.ts must not import from src/");
	const exportedTypes = [...protocol.matchAll(/^export type\s+(\w+)/gm)].map((m) => m[1]).sort();
	assert.deepEqual(exportedTypes, ["ClientMessage", "ScheduleTiming", "ServerMessage", "ViewMessage"]);
});

test("protocol: ScheduleTiming is defined in shared/protocol.ts with the original shape", () => {
	assert.match(protocol, /export type ScheduleTiming\s*=/);
	for (const kind of ["every", "daily", "weekly"]) {
		assert.ok(protocol.includes("kind: \"" + kind + "\""), "ScheduleTiming must keep the " + kind + " kind");
	}
	assert.match(protocol, /everySeconds:\s*number/);
	assert.match(protocol, /weekdays:\s*number\[\]/);
});

test("protocol: src/schedule.ts imports and re-exports ScheduleTiming from shared/protocol", () => {
	assert.match(schedule, /import\s+type\s*\{\s*ScheduleTiming\s*\}\s*from\s*"\.\.\/shared\/protocol\.js"/);
	assert.match(schedule, /export\s+type\s*\{\s*ScheduleTiming\s*\}/);
	assert.ok(!/export type ScheduleTiming\s*=/.test(schedule), "src/schedule.ts must not define ScheduleTiming locally");
});

test("protocol: src/server.ts imports ClientMessage type-only and defines no local union", () => {
	assert.match(server, /import\s+type\s*\{\s*ClientMessage\s*\}\s*from\s*"\.\.\/shared\/protocol\.js"\s*;/);
	assert.ok(!/(^|\n)\s*(export\s+)?type\s+ClientMessage\s*=/.test(server), "src/server.ts must not define type ClientMessage locally");
	assert.ok(!/\bScheduleTiming\b/.test(server), "src/server.ts no longer needs the ScheduleTiming import");
});

test("protocol: server dispatch for build-status is unchanged (no client build handler)", () => {
	assert.match(server, /msg\.type === "build-status"/);
	assert.ok(!/msg\.type === "build"/.test(server), "no client handler for the server-reply build message was added");
});
