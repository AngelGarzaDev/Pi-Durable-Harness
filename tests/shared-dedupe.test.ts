// Card 3B guard: the folder-name pattern and the push-branch rule each have ONE definition, in
// shared/confine.ts / shared/git-branch.ts, shared by the app (src/) and the runner (runner/).
// This test walks src/** and runner/** .ts files (fs only, no code under test imported beyond the
// shared constants) and fails if either regex is redefined there as a literal.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { FOLDER_RE, normalizeRepoDirectory, scopeFor, validScope } from "../shared/confine.ts";
import { AGENT_BRANCH, MAX_BRANCH_LENGTH, PUSH_BRANCH, PUSH_BRANCH_OK, isPushBranch } from "../shared/git-branch.ts";

const ROOT = join(import.meta.dirname, "..");

// Folder-name literal: /^\[A-Za-z0-9\]\[A-Za-z0-9.../ (the shared FOLDER_RE shape).
const FOLDER_LITERAL = /\/\^\[A-Za-z0-9\]\[A-Za-z0-9/;
// Agent-branch regex literal: agent\/[a-z0-9]... (AGENT_BRANCH / PUSH_BRANCH_OK shapes). Plain
// strings like "agent/<name>-<task>" in prose do not match (no backslash, no [a-z0-9]).
const AGENT_LITERAL = /agent\\\/[a-z0-9]/;
// A definition under any of the known names assigned a regex literal directly.
const NAMED_DEFINITION = /\b(?:FOLDER_RE|FOLDER_NAME_RE|FOLDER_OK|AGENT_BRANCH|PUSH_BRANCH_OK)\b[^\n=]*=\s*\//;

function tsFiles(dir: string): string[] {
	const out: string[] = [];
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const path = join(dir, entry.name);
		if (entry.isDirectory()) out.push(...tsFiles(path));
		else if (entry.isFile() && entry.name.endsWith(".ts")) out.push(path);
	}
	return out;
}

test("shared/confine.ts and shared/git-branch.ts exist and export the symbols", () => {
	for (const rel of ["shared/confine.ts", "shared/git-branch.ts"]) {
		assert.equal(existsSync(join(ROOT, rel)), true, `${rel} must exist`);
		const text = readFileSync(join(ROOT, rel), "utf8");
		assert.match(text, /export /, `${rel} must export its symbols`);
	}
	assert.ok(FOLDER_RE instanceof RegExp);
	assert.equal(typeof scopeFor, "function");
	assert.equal(typeof validScope, "function");
	assert.equal(FOLDER_RE.test("a-b_c.d"), true);
	assert.equal(FOLDER_RE.test("../etc"), false);
	assert.ok(AGENT_BRANCH instanceof RegExp);
	assert.ok(PUSH_BRANCH_OK instanceof RegExp);
	assert.equal(PUSH_BRANCH, "main");
	assert.equal(MAX_BRANCH_LENGTH, 80);
	assert.equal(typeof isPushBranch, "function");
	assert.equal(isPushBranch("main"), true);
	assert.equal(isPushBranch("agent/" + "a".repeat(70) + "-task"), false, "80-char cap applies");
	assert.equal(PUSH_BRANCH_OK.test("agent/a-task"), true);
	assert.equal(PUSH_BRANCH_OK.test("agent/" + "a".repeat(70) + "-task"), false, "regex form carries the 80-char cap too");
});

test("the in-sandbox file worker bind-mounts shared/ (its import graph leaves runner/)", () => {
	const client = readFileSync(join(ROOT, "runner", "file-worker-client.ts"), "utf8");
	assert.match(client, /join\(appRoot, "shared"\)/, "EXTRA_RO must bind shared/ or the worker dies inside bwrap (htpc gate 2026-12-12)");
});

test("no FOLDER_RE / push-branch regex literal is redefined in src/ or runner/", () => {
	const offenders: string[] = [];
	for (const dir of ["src", "runner"]) {
		for (const file of tsFiles(join(ROOT, dir))) {
			const lines = readFileSync(file, "utf8").split("\n");
			lines.forEach((line, i) => {
				if (FOLDER_LITERAL.test(line) || AGENT_LITERAL.test(line) || NAMED_DEFINITION.test(line)) {
					offenders.push(`${file.slice(ROOT.length + 1)}:${i + 1}: ${line.trim()}`);
				}
			});
		}
	}
	assert.deepEqual(offenders, [], "duplicate shared regex definition(s) outside shared/:\n" + offenders.join("\n"));
});

test("normalizeRepoDirectory: root forms, normalization, and refusals (GP-2)", () => {
	assert.equal(typeof normalizeRepoDirectory, "function");
	for (const root of [undefined, null, "", ".", "./", "././"]) {
		assert.equal(normalizeRepoDirectory(root), "", JSON.stringify(root));
	}
	assert.equal(normalizeRepoDirectory("Pi-Durable-Harness"), "Pi-Durable-Harness");
	assert.equal(normalizeRepoDirectory("./x/"), "x");
	assert.equal(normalizeRepoDirectory("./a/b/"), "a/b");
	assert.equal(normalizeRepoDirectory("a..b"), "a..b", "a segment merely containing dots is legal");
	assert.equal(normalizeRepoDirectory("my repo/sub dir"), "my repo/sub dir", "spaces are legal (structural, not FOLDER_RE)");
	assert.equal(normalizeRepoDirectory(".hidden/inner"), ".hidden/inner", "leading-dot names are legal");
	assert.equal(normalizeRepoDirectory("x".repeat(500)), "x".repeat(500));
	for (const bad of ["../x", "x/../y", "..", "x/./y", "/abs", "//abs", "~/x", "~x", "C:/x", "C:x", "a\\b", "x//y", "x\ty", "x".repeat(501), 123, true, {}, ["x"]]) {
		assert.equal(normalizeRepoDirectory(bad), undefined, JSON.stringify(bad));
	}
});
