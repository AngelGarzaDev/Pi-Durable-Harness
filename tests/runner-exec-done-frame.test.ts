// Runner exec setup failures must close the NDJSON stream with a done frame, not a bare stream end:
// handleExec sends 200 headers before runSandboxed, so a throw there (e.g. the egress relay will not
// start) used to reach handleError, which only ends the response — the app then reported a generic
// "runner closed the connection" instead of the real cause. server.ts listens on import, so the
// wiring is pinned by source checks here.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const server = readFileSync(join(root, "runner/server.ts"), "utf8");

test("handleExec wraps runSandboxed in a try/catch that emits a done frame", () => {
	const start = server.indexOf("async function handleExec");
	assert.ok(start >= 0, "handleExec exists");
	const body = server.slice(start, server.indexOf("\n}\n", start));
	assert.match(body, /try \{\s*\n\s*const r = await runSandboxed\(/);
	assert.match(body, /catch \(error\) \{/);
	assert.match(body, /\{ t: "done", result: \{ ok: false, error: wireError \} \}/);
});

test("the done-frame error is shaped as an exec error for the app decoder", () => {
	const start = server.indexOf("async function handleExec");
	const body = server.slice(start, server.indexOf("\n}\n", start));
	assert.match(body, /kind: "exec" as const, code: "spawn_error"/);
	// ExecutionError-shaped failures keep their own code via encodeError.
	assert.match(body, /encoded\.kind === "exec" \? encoded :/);
});

test("sandbox refusals still return through the normal done frame", () => {
	const start = server.indexOf("async function runSandboxed");
	const body = server.slice(start, server.indexOf("\n}\n", start));
	assert.match(body, /code: "sandbox_unavailable"/);
});
