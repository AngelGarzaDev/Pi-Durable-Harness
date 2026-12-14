// The runner must be typechecked. BW6 shipped a ReferenceError (missing `tmpdir` import in
// runner/server.ts) that only crashed confined bash after deployment, because tsconfig.json
// includes only src/ (rootDir src) and runner/ was never typechecked. `npm run typecheck`
// must run both configs, and runner imports must stay NodeNext-style (.js), so a plain
// strict check covers runner/ without allowImportingTsExtensions. See docs/IDEAS.md.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

test("npm run typecheck runs both the app and runner configs", () => {
	const pkg = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8")) as { scripts: Record<string, string> };
	assert.match(pkg.scripts.typecheck ?? "", /tsconfig\.json/, "typecheck covers src/");
	assert.match(pkg.scripts.typecheck ?? "", /tsconfig\.runner\.json/, "typecheck covers runner/");
});

test("tsconfig.runner.json includes runner/, browser/, egress/ and shared/ and stays strict", () => {
	const cfg = JSON.parse(readFileSync(join(repoRoot, "tsconfig.runner.json"), "utf8")) as {
		include?: string[];
		compilerOptions?: Record<string, unknown>;
	};
	// "shared" added by the Reports PR3 shared/ dedupe (runner modules import ../shared/*); pin flipped deliberately.
	assert.deepEqual(cfg.include, ["runner", "browser", "egress", "shared"]);
	assert.equal(cfg.compilerOptions?.strict, true);
	assert.equal(cfg.compilerOptions?.noEmit, true);
});

test("runner and browser imports use NodeNext .js specifiers, not .ts", () => {
	for (const dir of ["runner", "browser"]) {
		for (const file of readdirSync(join(repoRoot, dir)).filter((f) => f.endsWith(".ts"))) {
			const src = readFileSync(join(repoRoot, dir, file), "utf8");
			assert.doesNotMatch(src, /from\s+["'][^"']*\.ts["']/, `${dir}/${file}: no .ts import specifier`);
		}
	}
});
