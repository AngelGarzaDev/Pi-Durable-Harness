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

test("scrolling up within the bottom slack still stops following (upward intent beats slack, SCROLL-UP-FIX)", () => {
	// 575 is within the 40px slack of the bottom (600), but it is a retreat from lastTop 600: the reader
	// meant to scroll up, so following stops. The old slack-first ordering kept follow=true here, and the
	// next live render re-pinned to the bottom — the owner-visible trap (2026-12-23).
	assert.equal(s.followAfterScroll(true, { ...at(575), lastTop: 600 }), false);
	assert.equal(s.isAtBottom(at(575)), true, "the position really is within slack — ordering, not distance, decides");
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
	assert.match(app, /function refollowAfterLayout\(\) \{[\s\S]*?requestAnimationFrame\(\(\) => \{ (?:if \(appState\.anchor\) \{[^}]*return[^}]*\} )?appState\.follow = followAfterResize/, "the follow re-measure runs after paint, not at capture time");
	assert.match(app, /requestAnimationFrame\(\(\) => \{ if \(appState\.anchor\)/, "SCROLL-ON-SEND: an anchored reader is not refollowed by layout changes");
	assert.match(app, /window\.addEventListener\("resize", refollowAfterLayout\);/);
	assert.match(app, /out\.addEventListener\("toggle", refollowAfterLayout, true\);/);
	assert.match(app, /function setShowFilter[\s\S]*?paintShowFilter\(\);\s*refollowAfterLayout\(\);/, "VF2: switching the conversation filter re-measures follow after the paint");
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

test("app.js follow jump is instant and the transcript scroller is column flex (SCROLL-UP-FIX)", () => {
	const root = join(dirname(fileURLToPath(import.meta.url)), "..");
	const app = readFileSync(join(root, "public/app.js"), "utf8");
	// The follow branch must not inherit the transcript's CSS smooth scrolling: a plain scrollTop
	// assignment animated to the bottom on every ~100ms live render and ate upward scrolls.
	assert.match(app, /out\.scrollTo\(\{ top: out\.scrollHeight, behavior: "instant" \}\)/);
	assert.doesNotMatch(app, /out\.scrollTop = out\.scrollHeight/);
	// Reviewer MEDIUM: the deferred layout re-measure must sync the up-scroll baseline, or a
	// resize/collapse clamp landing after the rAF reads as scrolling up.
	assert.match(app, /appState\.follow = followAfterResize\([\s\S]*?appState\.lastTop = out\.scrollTop/);
	const css = readFileSync(join(root, "public/app.css"), "utf8");
	// Vertical overflow must ride the flex main axis (column), not fragile cross-axis wrapped lines.
	assert.match(css, /#transcript \{[^}]*flex-direction: column/);
	assert.doesNotMatch(css, /#transcript \{[^}]*flex-direction: row/);
	assert.match(css, /#transcript > \.entry-pill \{[^}]*align-self: center/);
	// The jump rail must not eat wheel/touch over the scrollbar-side edge; only ticks take clicks.
	assert.match(css, /#jumbrail \{[^}]*pointer-events: none/);
	assert.match(css, /\.jump-tick \{[^}]*pointer-events: auto/);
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
	assert.match(app, /const fetchGeneration = viewPatchStore\.generation\(\)/);
	assert.match(app, /fetchGeneration !== viewPatchStore\.generation\(\)/);
	assert.match(app, /prependEarlier\(msg\.entries, fetchGeneration\)/);
	assert.match(app, /dupPage/);
	assert.match(app, /any in-flight earlier page is stale/);
	// SCROLL-HISTORY-FIX: parked-at-top readers get no scroll events, so the
	// discard, full-baseline, window-drop and short-page paths re-trigger the
	// load themselves; a late page is applied instead of dropped (guard+dedupe
	// in the handler make it safe). The no-change return never re-triggers.
	assert.match(app, /const lateReply = wsRequester\.consumeLate\(msg\.requestId\);/);
	assert.match(app, /if \(lateReply && msg\.type !== "view-earlier"\) return;/);
	assert.match(app, /const wasLoadingEarlier = appState\.earlierRequestId !== null;/);
	assert.match(app, /const switchingToFull = msg\.conversationId !== appState\.viewConvId;/);
	assert.match(app, /appState\.earlierRequestId === requestId/);
	assert.match(app, /appState\.earlierGens\.get\(rid\)/);
	assert.match(app, /if \(appState\.earlierRequestId === null\) maybeLoadEarlier\(\)/);
	assert.match(app, /const unknownRid = rid !== undefined && fetchGeneration === undefined;/);
	assert.match(app, /if \(!isCurrent && appState\.earlierRequestId !== null\) return;/);
	assert.match(app, /appState\.earlierGens\.set\(requestId, fetchGeneration\)/);
	assert.match(app, /appState\.earlierGens\.delete\(rid\)/);
	assert.match(app, /if \(isCurrent\) \{ appState\.earlierRequestId = null; appState\.earlierLoading = false; \}/);
	assert.match(app, /switchingToFull\) \{ appState\.earlierRequestId = null; appState\.earlierLoading = false; \}/);
	assert.match(app, /switchingConversation\) \{ appState\.earlierRequestId = null; appState\.earlierLoading = false; \}/);
	assert.ok(app.indexOf("if (switchingToFull) { appState.earlierRequestId = null;") < app.indexOf("const wasLoadingEarlier = appState.earlierRequestId !== null;"), "wasLoadingEarlier is read after the conversation-switch slot free");
	assert.match(app, /if \(!wasLoadingEarlier\) maybeLoadEarlier\(\)/);
	assert.match(app, /const droppedFront = Array\.isArray\(msg\.droppedIds\)/);
	assert.match(app, /if \(droppedFront\) maybeLoadEarlier\(\)/);
	// Segment order in the earlier handler: exactly two re-triggers (discard +
	// changed-chain); the discard precedes the prepend, and the chain sits
	// after the no-change return, so a duplicate page cannot loop.
	const earlierSeg = app.slice(app.indexOf("function onViewEarlierMessage"), app.indexOf("function onResultKind"));
	assert.equal(earlierSeg.split("maybeLoadEarlier()").length - 1, 2, "earlier handler re-triggers only on discard and on changed-chain");
	assert.ok(earlierSeg.indexOf("maybeLoadEarlier()") < earlierSeg.indexOf("prependEarlier("), "discard re-trigger precedes the prepend");
	assert.ok(earlierSeg.indexOf("if (!applied.changed) return;") < earlierSeg.lastIndexOf("maybeLoadEarlier()"), "chain re-trigger is after the no-change return");
	assert.match(app, /fetchGeneration !== viewPatchStore\.generation\(\)\)\) \{[\s\S]{0,400}if \(appState\.earlierRequestId === null\) maybeLoadEarlier\(\)/);
	assert.match(app, /appState\.lastTop = out\.scrollTop;[\s\S]{0,300}chain the next page/);
});

test("SCROLL-ON-SEND: pickAnchorEntryId picks the send entry, or the latest own turn when opened mid-task", () => {
	const isOwn = (x) => typeof x.id === "string" && x.id.startsWith("u");
	const e = (id) => ({ id });
	assert.equal(s.pickAnchorEntryId([e("u1"), e("a1"), e("u2")], isOwn, null), "u2");
	assert.equal(s.pickAnchorEntryId([e("u1"), e("a1"), e("u2"), e("a2")], isOwn, "u1"), "u2");
	assert.equal(s.pickAnchorEntryId([e("u1"), e("a1"), e("u2"), e("a2"), e("u3")], isOwn, "u2"), "u3"); // review F1: baseline is the newest prior own turn; anchor is the first own AFTER it, never an earlier one
	assert.equal(s.pickAnchorEntryId([e("u1"), e("u2")], isOwn, "u2"), null); // review F1: pre-echo render - baseline is the newest own turn, nothing after it yet
	assert.equal(s.pickAnchorEntryId([e("u1")], isOwn, "u1"), null);
	assert.equal(s.pickAnchorEntryId([e("a1")], isOwn, "u1"), null);
	assert.equal(s.pickAnchorEntryId(null, isOwn, null), null);
});

test("SCROLL-ON-SEND: anchorScrollTop clamps into the scrollable range", () => {
	assert.equal(s.anchorScrollTop(120, 600), 120);
	assert.equal(s.anchorScrollTop(900, 600), 600);
	assert.equal(s.anchorScrollTop(-5, 600), 0);
	assert.equal(s.anchorScrollTop(NaN, 600), 0);
});

test("SCROLL-ON-SEND: anchorRelease hands back to follow past one viewport below the anchor", () => {
	assert.equal(s.anchorRelease({ scrollHeight: 1000, anchorBottom: 300, clientHeight: 400 }), true);
	assert.equal(s.anchorRelease({ scrollHeight: 1000, anchorBottom: 800, clientHeight: 400 }), false);
	assert.equal(s.anchorRelease({ scrollHeight: 1000, anchorBottom: 600, clientHeight: 400 }), false);
	assert.equal(s.anchorRelease({ scrollHeight: NaN, anchorBottom: 300, clientHeight: 400 }), false);
});

test("SCROLL-ON-SEND: anchorStillHeld tolerates the slack but any real scroll away cancels", () => {
	const SLACK = 40;
	assert.equal(s.anchorStillHeld({ scrollTop: 200, anchorTop: 200, maxTop: 600 }), true);
	assert.equal(s.anchorStillHeld({ scrollTop: 200 + SLACK, anchorTop: 200, maxTop: 600 }), true);
	assert.equal(s.anchorStillHeld({ scrollTop: 200 + SLACK + 60, anchorTop: 200, maxTop: 600 }), false);
	assert.equal(s.anchorStillHeld({ scrollTop: 100, anchorTop: 200, maxTop: 600 }), false);
	assert.equal(s.anchorStillHeld({ scrollTop: 600, anchorTop: 900, maxTop: 600 }), true);
	assert.equal(s.anchorStillHeld({ scrollTop: NaN, anchorTop: 200, maxTop: 600 }), false);
});

test("SCROLL-ON-SEND: app.js and capture.js wire the anchor end to end", () => {
	const here = dirname(fileURLToPath(import.meta.url));
	const appSrc = readFileSync(join(here, "../public/app.js"), "utf8");
	const captureSrc = readFileSync(join(here, "../public/voice/capture.js"), "utf8");
	assert.match(appSrc, /box\.dataset\.entryId = e\.id/);
	assert.match(appSrc, /pendingAnchor = \{ conversationId: appState\.viewConvId, baselineId: appState\.lastOwnEntryId/);
	assert.match(appSrc, /anchorRelease\(\{ scrollHeight: out\.scrollHeight, anchorBottom: pos\.bottom, clientHeight: out\.clientHeight \}\)/);
	assert.match(appSrc, /switchingToFull\) \{ appState\.anchor = null; appState\.pendingAnchor = null; if \(workingText\(msg\.working\)\) appState\.pendingAnchor/);
	assert.match(captureSrc, /pendingAnchor = \{ conversationId: appState\.viewConvId, baselineId: appState\.lastOwnEntryId/);
	assert.match(captureSrc, /if \(!\(appState\.workingById && appState\.workingById\[String\(appState\.viewConvId\)\]\)\) appState\.pendingAnchor/, "review F2: spoken turns get the typed-send idle guard");
	assert.match(appSrc, /whenBusy !== "steer" && !\(appState\.workingById && appState\.workingById\[String\(appState\.viewConvId\)\]\)\)/, "review F2/F3: idle-only send condition");
	assert.match(appSrc, /else \{ appState\.pendingAnchor = null; appState\.anchor = null; \}/, "review F2: busy/steer send cancels any existing anchor");
	assert.match(appSrc, /anchorStillHeld\(\{ scrollTop: out\.scrollTop, anchorTop: relTop/, "review F3: scroll listener cancels the anchor on manual scroll");
	assert.match(appSrc, /switchingConversation\) \{ appState\.anchor = null; appState\.pendingAnchor = null; appState\.follow = true; \}/, "review F3/F4: patch-path switch clears the anchor and lands at the newest message");
	assert.match(appSrc, /if \(!appState\.anchor\) \{ out\.scrollTo\(\{ top: anchoredScrollTop\(out\.scrollTop, out\.scrollHeight - prevHeight\)/, "review F3: load-earlier skips its restore jump while anchored");
	assert.match(appSrc, /anchoredTop !== null\) \{ appState\.follow = false; out\.scrollTo\(\{ top: anchoredTop, behavior: "instant" \}\);/, "review F3: render tail pins the anchored entry to the top");
	assert.match(appSrc, /else if \(anchorEl\.offsetHeight\)/, "review F5: a hidden anchor is kept, not dropped");
});
