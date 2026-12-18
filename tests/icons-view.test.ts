// PR3-2: shared stroke icons (public/views/icons-view.js) plus its app.js/server wiring.
// Static pins on the source files; no DOM execution.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ICONS } from "../public/views/icons-view.js";

const root = join(import.meta.dirname, "..");
const read = (rel: string) => readFileSync(join(root, rel), "utf8");
const appJs = read("public/app.js");
const server = read("src/server.ts");
const iconsSrc = read("public/views/icons-view.js");

// 2026-12-18 flip: gear/plus/pin entries removed with their folder-row buttons
// (settings/new-chat/pin-unpin are Folder actions menu text items now).
test("ICONS has exactly the close/more keys", () => {
	assert.deepEqual(Object.keys(ICONS).sort(), ["close", "more"]);
});

test("ICONS is deeply frozen", () => {
	assert.ok(Object.isFrozen(ICONS), "ICONS is frozen");
	assert.ok(Object.isFrozen(ICONS.more), "an entry is frozen");
	assert.ok(Object.isFrozen(ICONS.more.paths), "an entry paths array is frozen");
	assert.ok(Object.isFrozen(ICONS.more.circles), "an entry circles array is frozen");
	assert.ok(Object.isFrozen(ICONS.more.circles[0]), "a circle object is frozen");
});

test("the removed gear/plus/pin glyphs are gone from icons-view.js and app.js", () => {
	assert.doesNotMatch(iconsSrc, /\bgear:|\bplus:|\bpin:/);
	assert.ok(!appJs.includes('iconSvg("gear")'), "no gear glyph button remains");
	assert.ok(!appJs.includes('iconSvg("plus")'), "no plus glyph button remains");
	assert.ok(!appJs.includes('iconSvg("pin")'), "no pin glyph button remains");
});

test("more and close entries are exact", () => {
	assert.deepEqual(ICONS.more.paths, [], "more has no paths");
	assert.equal(ICONS.more.circles.length, 3, "more has exactly 3 circles");
	assert.deepEqual(
		ICONS.more.circles,
		[
			{ cx: 12, cy: 5, r: 1.75 },
			{ cx: 12, cy: 12, r: 1.75 },
			{ cx: 12, cy: 19, r: 1.75 },
		],
		"more circles are cx=12 r=1.75 at cy 5/12/19",
	);
	assert.equal(ICONS.more.filled, true, "more is filled");
	assert.deepEqual(ICONS.close.paths, ["M6 6l12 12M18 6L6 18"], "close path exact");
	assert.deepEqual(ICONS.close.circles, [], "close has no circles");
	assert.equal(ICONS.close.filled, false, "close is stroked");
	// pin entry removed 2026-12-18 (see keys test).
});

test("icons-view.js is a pure module: no DOM access", () => {
	assert.ok(!iconsSrc.includes("document"), "icons-view.js references no document");
	assert.ok(!iconsSrc.includes("window"), "icons-view.js references no window");
	assert.ok(!iconsSrc.includes("innerHTML"), "icons-view.js never uses innerHTML");
});

test("icons-view.js is served (in PUBLIC_FILES)", () => {
	// PR7-1 flip: PUBLIC_FILES is built from disk at startup; served-ness is pinned behaviourally in tests/static-files.test.ts (same-strength central coverage).
});

test("app.js imports ICONS, defines iconSvg and swaps every remaining glyph button to it", () => {
	// PR7-2 flip (same-strength): view modules moved to public/views/; app.js spec is ./views/<name>.js.
	assert.ok(appJs.includes('from "./views/icons-view.js"'), "app.js imports from icons-view.js");
	assert.ok(appJs.includes("ICONS"), "app.js imports ICONS");
	assert.ok(appJs.includes("function iconSvg(name)"), "app.js defines iconSvg(name)");
	for (const name of ["more", "close"]) {
		assert.ok(appJs.includes(`iconSvg("${name}")`), `app.js appends iconSvg("${name}")`);
	}
	assert.ok(!appJs.includes('railBtn.textContent = on ? "»" : "«"'), "the railBtn textContent glyph swap is gone");
	assert.ok(appJs.includes('railBtn.setAttribute("aria-label", on ? "Expand chats bar" : "Collapse chats bar")'), "applyRail swaps the railBtn aria-label instead");
});
