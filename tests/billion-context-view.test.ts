// billion-context BC8: transcript lines for folds and unfolds, the UI switch and the credit line.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { billionContextLine, BILLION_CONTEXT_CREDIT, foldLine, unfoldLine } from "../public/views/billion-context-view.js";

const fold = {
	kind: "bc.fold",
	data: { startRef: "m00003", endRef: "m00005", refs: ["m00003", "m00004", "m00005"], summary: "SUMMARY-TEXT" },
};

test("a fold shows its range, count and summary", () => {
	assert.equal(foldLine(fold), "Folded m00003–m00005 (3 entries). Summary: SUMMARY-TEXT");
	assert.equal(billionContextLine(fold), foldLine(fold));
});

test("a single-entry fold shows one ref and singular wording", () => {
	const one = { kind: "bc.fold", data: { startRef: "m00007", endRef: "m00007", refs: ["m00007"], summary: "s" } };
	assert.equal(foldLine(one), "Folded m00007 (1 entry). Summary: s");
});

test("an unfold shows the range it restored", () => {
	const unfold = { kind: "bc.unfold", data: { fold: "e1", refs: ["m00003", "m00004", "m00005"] } };
	assert.equal(unfoldLine(unfold), "Unfolded m00003–m00005: the original messages are back in view.");
	assert.equal(billionContextLine(unfold), unfoldLine(unfold));
});

test("other entries get no billion-context line", () => {
	assert.equal(billionContextLine({ kind: "pi.user", data: {} }), null);
	assert.equal(billionContextLine(null), null);
});

test("the credit line names billion-context with its link", () => {
	assert.match(BILLION_CONTEXT_CREDIT, /billion-context \(MIT\) by ranxianglei, https:\/\/github\.com\/ranxianglei\/billion-context/);
	const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
	assert.ok(html.includes('href="https://github.com/ranxianglei/billion-context"'), "index.html links to billion-context");
	assert.ok(html.includes('id="billioncontext"'), "the Fold context switch is in the page");
});

// Regression: the ws "billioncontext" reply passed the whole message to showBillionContext(on), so the box
// was always checked (an object is never === false). The reply must pass the boolean msg.on.
test("the switch reply passes the boolean on, not the message", () => {
	const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
	assert.ok(app.includes("showBillionContext(msg.on)"), "app.js passes msg.on to showBillionContext");
	assert.ok(!app.includes("showBillionContext(msg);"), "app.js does not pass the whole message");
});
