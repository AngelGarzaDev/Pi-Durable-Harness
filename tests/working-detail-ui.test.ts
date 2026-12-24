import { test } from "node:test";
import assert from "node:assert/strict";
import { readPublic } from "./helpers/ui-source.ts";
import { workingDetailText } from "../public/views/working-view.js";

test("workingDetailText gives null for missing or unusable detail", () => {
	assert.equal(workingDetailText(null), null);
	assert.equal(workingDetailText(undefined), null);
	assert.equal(workingDetailText("npm test"), null);
	assert.equal(workingDetailText(42), null);
	assert.equal(workingDetailText(true), null);
	assert.equal(workingDetailText({}), null);
	assert.equal(workingDetailText({ truncated: true }), null);
	assert.equal(workingDetailText({ text: 42 }), null);
	assert.equal(workingDetailText({ text: "" }), null);
	assert.equal(workingDetailText({ text: "   " }), null);
	assert.equal(workingDetailText({ text: " \n\t " }), null);
});

test("workingDetailText passes plain text through unchanged", () => {
	assert.equal(workingDetailText({ text: "npm test" }), "npm test");
	assert.equal(workingDetailText({ text: "npm test", truncated: false }), "npm test");
	assert.equal(workingDetailText({ text: "npm test", truncated: 1 }), "npm test");
	assert.equal(workingDetailText({ text: "  npm test  " }), "  npm test  ");
});

test("workingDetailText appends the truncated suffix only when truncated is true", () => {
	assert.equal(workingDetailText({ text: "npm test", truncated: true }), "npm test\n… (truncated)");
});

test("working-view.js stays free of browser globals", () => {
	const source = readPublic("views/working-view.js"); // PR7-2 flip: view modules in public/views/
	assert.equal(source.includes("document"), false);
	assert.equal(source.includes("window"), false);
});

test("the page working text is a button controlling a detail panel before the dock", () => {
	const html = readPublic("index.html");
	assert.match(html, /<div id="working" class="working" hidden role="status" aria-live="polite">/);
	assert.match(html, /<span class="spinner" aria-hidden="true"><\/span>/);
	assert.doesNotMatch(html, /<span id="workingtext"/);
	assert.match(html, /<span id="workingelapsed" aria-hidden="true"><\/span>/);

	const buttonStart = html.indexOf('<button type="button" id="workingtext"');
	assert.ok(buttonStart >= 0, "button#workingtext present");
	const buttonTag = html.slice(buttonStart, html.indexOf(">", buttonStart) + 1);
	assert.match(buttonTag, /type="button"/);
	assert.match(buttonTag, /aria-expanded="false"/);
	assert.match(buttonTag, /aria-controls="workingdetail"/);
	assert.match(buttonTag, /\bdisabled\b/);

	const preStart = html.indexOf('<pre id="workingdetail"');
	assert.ok(preStart >= 0, "pre#workingdetail present");
	const preTag = html.slice(preStart, html.indexOf(">", preStart) + 1);
	assert.equal(preTag, '<pre id="workingdetail" hidden tabindex="0">');
	assert.doesNotMatch(preTag, /\brole=/);
	assert.doesNotMatch(preTag, /aria-live/);

	const workingClose = html.indexOf("</div>", html.indexOf('id="working"'));
	assert.ok(preStart > workingClose, "detail panel after #working closes");
	assert.ok(html.indexOf('id="workingelapsed"') < html.indexOf('id="workingdetail"'), "elapsed before detail");
	assert.ok(html.indexOf('id="workingdetail"') < html.indexOf('id="dock"'), "detail before dock");
});

test("app.js wires the working detail into the view branch without touching the pinned chat-switch line", () => {
	const appJs = readPublic("app.js");
	assert.ok(appJs.includes("workingDetailText"), "app.js imports workingDetailText");
	const showAt = appJs.indexOf("showWorking(msg.working);");
	const detailAt = appJs.indexOf("showWorkingDetail(msg.workingDetail, !!workingText(msg.working));");
	assert.ok(showAt >= 0, "showWorking call present");
	assert.ok(detailAt > showAt, "showWorkingDetail follows showWorking");
	assert.ok(appJs.includes("if (msg.conversationId !== appState.viewConvId) { appState.viewConvId = msg.conversationId; resetWorkingTimer(); }"), "pinned chat-switch line unchanged");
});

test("app.css styles the working detail panel in the base rules and the last phone block", () => {
	const css = readPublic("app.css");
	// Exactly-two-760px ownership lives in css-tokens.test.ts (FO T5 dedup); the #workingdetail asserts below stay.
	assert.ok(css.includes("#workingdetail { width: calc(100% - 1.5rem); }"), "phone width rule present");
	const baseAt = css.indexOf("#workingdetail {");
	assert.ok(baseAt >= 0, "base #workingdetail rule present");
	assert.ok(css.slice(baseAt, css.indexOf("}", baseAt)).includes("max-width: var(--col)"), "base rule uses --col");
});

test("WORKMIN: working detail default follows view mode; the click toggle still collapses it", () => {
	const state = readPublic("state.js");
	assert.ok(state.includes("workingDetailOpen: true,"), "state initial default (pre-mode) unchanged");
	const appJs = readPublic("app.js");
	assert.equal(appJs.includes("workingDetailOpen = true; // WORK-1"), false, "WORK-1 always-shown resets replaced");
	const resets = appJs.split("appState.workingDetailOpen = boxesExpandedByDefault(showFilterMode);").length - 1;
	assert.ok(resets >= 4, "mode-aware default reset in resetWorkingTimer, showWorkingDetail, applyShowFilter, setShowFilter");
	const applyAt = appJs.indexOf("function applyShowFilter(chatId) {");
	assert.ok(applyAt >= 0, "applyShowFilter present");
	assert.ok(appJs.slice(applyAt, appJs.indexOf("function setShowFilter", applyAt)).includes("appState.workingDetailOpen = boxesExpandedByDefault(showFilterMode);"), "applying a stored mode resets the working detail to that mode default");
	const setAt = appJs.indexOf("function setShowFilter(mode) {");
	assert.ok(setAt >= 0, "setShowFilter present");
	const setSlice = appJs.slice(setAt, appJs.indexOf("for (const btn of", setAt));
	assert.ok(setSlice.includes("appState.workingDetailOpen = boxesExpandedByDefault(showFilterMode);"), "switching mode resets the working detail to the new mode default");
	assert.ok(setSlice.includes("renderWorkingDetail();"), "switching mode re-renders the working detail panel");
	assert.ok(appJs.includes("const open = enabled && appState.workingDetailOpen;"), "panel follows the flag whenever detail text exists while busy");
	assert.ok(appJs.includes("appState.workingDetailOpen = !appState.workingDetailOpen;"), "clicking the working label still toggles it closed/open");
});
