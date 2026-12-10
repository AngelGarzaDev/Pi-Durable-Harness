#!/usr/bin/env node
// Bump package.json to a new strictly-greater semver for a release tag (AU2).
// Usage: node scripts/bump-version.mjs <X.Y.Z|vX.Y.Z> [--file <path-to-package.json>]
// Prints the git tag (vX.Y.Z) on stdout when the bump succeeds; exits nonzero, leaving the
// file unchanged, on a malformed version or a version that is not greater than the current one.
import { readFileSync, writeFileSync } from "node:fs";

function fail(message) {
	console.error(`bump-version: ${message}`);
	process.exit(1);
}

const args = process.argv.slice(2);
let file = "package.json";
let versionArg;
for (let i = 0; i < args.length; i++) {
	if (args[i] === "--file" && args[i + 1]) {
		file = args[++i];
	} else if (args[i].startsWith("--file=")) {
		file = args[i].slice("--file=".length);
	} else if (!versionArg) {
		versionArg = args[i];
	} else {
		fail(`unexpected argument ${args[i]}`);
	}
}
if (!versionArg) fail("usage: node scripts/bump-version.mjs <X.Y.Z|vX.Y.Z> [--file <path>]");

const version = versionArg.startsWith("v") ? versionArg.slice(1) : versionArg;
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
if (!SEMVER.test(version)) fail(`${versionArg} is not an X.Y.Z semver`);

function parts(v) {
	const m = SEMVER.exec(v);
	if (!m) fail(`${v} is not an X.Y.Z semver`);
	return [Number(m[1]), Number(m[2]), Number(m[3])];
}

let pkg;
try {
	pkg = JSON.parse(readFileSync(file, "utf8"));
} catch {
	fail(`cannot read/parse ${file}`);
}
const current = parts(String(pkg.version ?? ""));
const next = parts(version);
const cmp = next[0] - current[0] || next[1] - current[1] || next[2] - current[2];
if (cmp <= 0) fail(`${version} must be greater than the current package.json version ${pkg.version}`);

pkg.version = version;
writeFileSync(file, `${JSON.stringify(pkg, null, 2)}\n`);
console.log(`v${version}`);
