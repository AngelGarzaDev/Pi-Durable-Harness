// Transcript auto-scroll rule (public/scroll-follow.js): stop following when the person scrolls up, resume at the bottom.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
// @ts-expect-error browser module, plain JS
import * as s from "../public/scroll-follow.js";

// A transcript 1000 px tall in a 400 px window: the bottom is scrollTop 600.
const at = (scrollTop: number) => ({ scrollTop, clientHeight: 400, scrollHeight: 1000 });

test("at the bottom, within the slack, counts as bottom", () => {
	assert.equal(s.isAtBottom(at(600)), true);
	assert.equal(s.isAtBottom(at(560)), true);
	assert.equal(s.isAtBottom(at(559)), false);
});

test("scrolling up while following stops following", () => {
	assert.equal(s.followAfterScroll(true, { ...at(300), lastTop: 600 }), false);
});

test("scrolling down without reaching the bottom keeps the current state", () => {
	assert.equal(s.followAfterScroll(false, { ...at(400), lastTop: 300 }), false);
	assert.equal(s.followAfterScroll(true, { ...at(400), lastTop: 300 }), true);
});

test("reaching the bottom again resumes following", () => {
	assert.equal(s.followAfterScroll(false, { ...at(600), lastTop: 300 }), true);
});

test("content growing below the reader does not stop following", () => {
	// scrollTop unchanged (lastTop 300), scrollHeight grew: still not at the bottom, but not scrolled up either.
	assert.equal(s.followAfterScroll(true, { scrollTop: 300, clientHeight: 400, scrollHeight: 1200, lastTop: 300 }), true);
});

test("a resize that lands the reader at the bottom resumes following", () => {
	assert.equal(s.followAfterResize(false, at(600)), true);
});

test("a resize that leaves the reader mid-transcript keeps the current state", () => {
	assert.equal(s.followAfterResize(false, at(300)), false);
	assert.equal(s.followAfterResize(true, at(300)), true, "a resize never stops following");
});

test("a smooth scroll down toward the bottom is not read as scrolling up", () => {
	assert.equal(s.followAfterScroll(true, { ...at(100), lastTop: 50 }), true);
});

test("app.js defers refollowAfterLayout to rAF and wires resize + capture toggle", () => {
	const root = join(dirname(fileURLToPath(import.meta.url)), "..");
	const app = readFileSync(join(root, "public/app.js"), "utf8");
	assert.match(app, /function refollowAfterLayout\(\) \{[\s\S]*?requestAnimationFrame\(\(\) => \{ appState\.follow = followAfterResize/, "the follow re-measure runs after paint, not at capture time");
	assert.match(app, /window\.addEventListener\("resize", refollowAfterLayout\);/);
	assert.match(app, /out\.addEventListener\("toggle", refollowAfterLayout, true\);/);
});

// PLAN LE2: load-earlier paging helpers.
test("shouldLoadEarlier fires only near the top, with earlier entries unfetched and no load running", () => {
	const base = { scrollTop: 0, hasEarlier: true, loading: false, oldestId: "m00001" };
	assert.equal(s.shouldLoadEarlier(base), true);
	assert.equal(s.shouldLoadEarlier({ ...base, scrollTop: s.EARLIER_LOAD_THRESHOLD }), true);
	assert.equal(s.shouldLoadEarlier({ ...base, scrollTop: s.EARLIER_LOAD_THRESHOLD + 1 }), false);
	assert.equal(s.shouldLoadEarlier({ ...base, hasEarlier: false }), false);
	assert.equal(s.shouldLoadEarlier({ ...base, loading: true }), false);
	assert.equal(s.shouldLoadEarlier({ ...base, oldestId: undefined }), false);
	assert.equal(s.shouldLoadEarlier({ ...base, oldestId: null }), false);
	assert.equal(s.shouldLoadEarlier({ ...base, scrollTop: Number.NaN }), false);
	assert.equal(s.shouldLoadEarlier({ ...base, oldestId: 42 }), true);
	assert.equal(s.EARLIER_LOAD_THRESHOLD, 240);
});

test("anchoredScrollTop adds the prepended height and clamps junk", () => {
	assert.equal(s.anchoredScrollTop(100, 250), 350);
	assert.equal(s.anchoredScrollTop(0, 240), 240);
	assert.equal(s.anchoredScrollTop(100, -50), 100); // negative added height counts as 0
	assert.equal(s.anchoredScrollTop(Number.NaN, 100), 100);
	assert.equal(s.anchoredScrollTop(100, Number.NaN), 100);
	assert.equal(s.anchoredScrollTop(100, Number.POSITIVE_INFINITY), 100);
	assert.equal(s.anchoredScrollTop(-10, 5), 0); // never negative
});

test("app.js wires the load-earlier path (scroll listener, request, handler arm)", () => {
	const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
	assert.match(app, /maybeLoadEarlier\(\)/);
	assert.match(app, /shouldLoadEarlier/);
	assert.match(app, /"chat\.earlier"/);
	assert.match(app, /viewPatchStore\.prependEarlier/);
	assert.match(app, /"view-earlier": onViewEarlierMessage/);
	assert.match(app, /anchoredScrollTop/);
	// Reviewer M1 wiring: generation captured at send, stale pages ignored,
	// duplicate pages keep paging progress, full views clear the loading flag.
	assert.match(app, /earlierGeneration = viewPatchStore\.generation\(\)/);
	assert.match(app, /appState\.earlierGeneration !== viewPatchStore\.generation\(\)/);
	assert.match(app, /prependEarlier\(msg\.entries, appState\.earlierGeneration\)/);
	assert.match(app, /dupPage/);
	assert.match(app, /any in-flight earlier page is stale/);
});
