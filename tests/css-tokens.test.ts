// Card 4A (Reports PR4) CSS token guard: colour/radius literals live in the :root token block.
// Outside :root a hex/rgba literal is allowed only on a line carrying the allow-list marker
// comment (/* literal: ... */) — used for the documented exceptions (accent alphas and
// scrim/backdrop/shadow colours), which stay literal on purpose. No DOM execution.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const css = readFileSync(join(import.meta.dirname, "..", "public/app.css"), "utf8");
const rootStart = css.indexOf(":root");
assert.ok(rootStart >= 0, ":root token block exists");
const rootEnd = css.indexOf("}", rootStart);
const rootBlock = css.slice(rootStart, rootEnd + 1);
const outsideLines = (css.slice(0, rootStart) + css.slice(rootEnd + 1)).split("\n");

test("no hex/rgba literals outside :root except allow-listed accent-alpha/scrim lines", () => {
	const literal = /#[0-9a-fA-F]{3,8}(?![0-9a-fA-F])|\brgba?\(/;
	const offenders = outsideLines.filter((line) => literal.test(line) && !line.includes("/* literal:"));
	assert.deepEqual(offenders, [], "every literal colour outside :root carries a /* literal: ... */ allow-list marker");
	// The documented exceptions really are still there, marked: accent alphas and scrims.
	assert.ok(outsideLines.some((l) => l.includes("rgba(122, 162, 247, .14)") && l.includes("/* literal: accent alpha */")), "accent alpha stays literal and allow-listed");
	assert.ok(outsideLines.some((l) => l.includes("dialog::backdrop") && l.includes("/* literal: scrim */")), "backdrop scrim stays literal and allow-listed");
});

test("radius literals outside :root use the radius tokens, defined once in :root", () => {
	assert.deepEqual(
		outsideLines.filter((line) => /border-radius:\s*(8px|12px|10px)\b/.test(line)),
		[],
		"no border-radius: 8px/10px/12px literals outside :root",
	);
	assert.match(rootBlock, /--radius-sm: 8px;/, "--radius-sm token is 8px");
	assert.match(rootBlock, /--radius-lg: 12px;/, "--radius-lg token is 12px");
	assert.match(rootBlock, /--radius: 10px;/, "--radius token is 10px");
});

test("no token is defined as a reference to itself", () => {
	assert.doesNotMatch(css, /(--[\w-]+):\s*var\(\1\)/, "a self-referential token would compute to nothing");
});
