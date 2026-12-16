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
// was always checked (an object is never === false). BCUI-1 flip: the reply now carries the full config,
// so the handler passes msg.config (the tested values ride on it), still never the whole message.
test("the switch reply passes msg.config, not the message", () => {
	const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
	assert.ok(app.includes("showBillionContext(msg.config)"), "app.js passes msg.config to showBillionContext");
	assert.ok(!app.includes("showBillionContext(msg.on)"), "app.js does not pass only msg.on (protection fields would never fill)");
	assert.ok(!app.includes("showBillionContext(msg);"), "app.js does not pass the whole message");
});

test("BCUI-1: panel protection controls exist, are exported, send one frame, and are clobber-guarded", () => {
	const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
	for (const [id, type] of [["bcprotected", "text"], ["bclatest", "text"], ["bckeeprecent", "number"], ["bcturnaligned", "checkbox"]] as const) {
		assert.ok(html.includes(`type="${type}" id="${id}"`), `#${id} is a ${type} control`);
	}
	const state = readFileSync(new URL("../public/state.js", import.meta.url), "utf8");
	for (const name of ["bcProtected", "bcLatest", "bcKeepRecent", "bcTurnAligned"]) assert.ok(state.includes(`export const ${name} = /** @type {HTMLInputElement | null} */ (document.getElementById(`), `state.js exports ${name}`);
	const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
	assert.ok(app.includes("function sendBcProtection()"), "app.js defines sendBcProtection");
	assert.ok(app.includes("protectedTools: list(bcProtected.value)"), "sendBcProtection sends protectedTools");
	assert.ok(app.includes("protectedLatestTools: list(bcLatest.value)"), "sendBcProtection sends protectedLatestTools");
	assert.ok(app.includes("compressKeepRecent: Number(bcKeepRecent.value || 3)"), "sendBcProtection sends compressKeepRecent (empty defaults to 3)");
	assert.ok(app.includes("turnAligned: bcTurnAligned.checked"), "sendBcProtection sends turnAligned");
	for (const el of ["bcProtected", "bcLatest", "bcKeepRecent", "bcTurnAligned"]) assert.ok(app.includes(`${el}.onchange = () => void sendBcProtection()`), `${el} onchange sends the protection frame`);
	// Views stream constantly: text/number fills must never clobber the field being edited.
	for (const el of ["bcProtected", "bcLatest", "bcKeepRecent"]) assert.ok(app.includes(`document.activeElement !== ${el}`), `${el} fill is activeElement-guarded`);
	assert.ok(app.includes("bcTurnAligned.checked = !!c.turnAligned"), "turnAligned checkbox fills unguarded");
	const protocol = readFileSync(new URL("../shared/protocol.ts", import.meta.url), "utf8");
	assert.ok(protocol.includes("billionContext: BillionContextViewConfig"), "ViewMessage.billionContext is the config type");
	assert.ok(protocol.includes('{ type: "billioncontext"; conversationId: number; on: boolean; config: BillionContextViewConfig }'), "billioncontext reply carries config");
	const server = readFileSync(new URL("../src/server.ts", import.meta.url), "utf8");
	assert.ok(server.includes("billionContext: billionContext.configFor(conv.id)"), "view payload sends the full config");
});
