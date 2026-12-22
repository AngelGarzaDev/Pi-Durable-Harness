// The Settings dialog must be hidden while closed. A plain `#globaldlg { display: flex }`
// overrides the browser's `dialog:not([open])` rule and shows the dialog on every page load.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const html = readFileSync(join(import.meta.dirname, "..", "public", "index.html"), "utf8");
const css = readFileSync(join(import.meta.dirname, "..", "public", "app.css"), "utf8");

test("the settings dialog sets no display outside [open]", () => {
	const rules = [...css.matchAll(/#globaldlg(\[open\])?\s*\{([^}]*)\}/g)];
	const unscoped = rules.filter((r) => !r[1] && /\bdisplay\s*:/.test(r[2]));
	assert.equal(unscoped.length, 0, "display on bare #globaldlg would show the closed dialog");
	const open = rules.filter((r) => r[1] && /\bdisplay\s*:\s*flex/.test(r[2]));
	assert.ok(open.length >= 1, "display: flex must apply only under #globaldlg[open]");
});

test("no backdrop-filter anywhere in app.css (full-viewport blurred backdrop = laggy cursor with Settings open)", () => {
	assert.doesNotMatch(css, /backdrop-filter/, "#globaldlg is full-viewport and opaque, so backdrop blur is invisible yet repaints the whole screen every frame");
});
