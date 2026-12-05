// deploy/portal/start.sh refuses to start when a portal secret is missing or empty, before any Python runs.
// Without this guard the MCP server starts, the admin API does not, and the app's panel fails silently.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const START = resolve("deploy/portal/start.sh");

function start(env: Record<string, string>) {
	const r = spawnSync("sh", [START], {
		encoding: "utf8",
		env: { PATH: process.env.PATH ?? "/usr/bin:/bin", ...env },
	});
	return { code: r.status, err: r.stderr };
}

function dirWith(files: Record<string, string>) {
	const dir = mkdtempSync(join(tmpdir(), "pdw-portal-start-"));
	for (const [name, value] of Object.entries(files)) writeFileSync(join(dir, name), value);
	return dir;
}

test("start refuses when portal_admin_token is missing", () => {
	const dir = dirWith({ portal_token: "a".repeat(64) });
	const r = start({
		PORTAL_TOKEN_FILE: join(dir, "portal_token"),
		PORTAL_ADMIN_TOKEN_FILE: join(dir, "portal_admin_token"),
	});
	assert.equal(r.code, 1);
	assert.match(r.err, /portal: secret portal_admin_token is missing: .*portal_admin_token \(see docs\/UPGRADING.md\)/);
});

test("start refuses when portal_admin_token is empty (the 0-byte file from a real install)", () => {
	const dir = dirWith({ portal_token: "a".repeat(64), portal_admin_token: "" });
	const r = start({
		PORTAL_TOKEN_FILE: join(dir, "portal_token"),
		PORTAL_ADMIN_TOKEN_FILE: join(dir, "portal_admin_token"),
	});
	assert.equal(r.code, 1);
	assert.match(r.err, /portal: secret portal_admin_token is empty/);
});

test("start refuses when portal_token is whitespace only", () => {
	const dir = dirWith({ portal_token: " \n", portal_admin_token: "b".repeat(64) });
	const r = start({
		PORTAL_TOKEN_FILE: join(dir, "portal_token"),
		PORTAL_ADMIN_TOKEN_FILE: join(dir, "portal_admin_token"),
	});
	assert.equal(r.code, 1);
	assert.match(r.err, /portal: secret portal_token is empty/);
});
