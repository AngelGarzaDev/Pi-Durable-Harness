import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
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
	const dir = join(import.meta.dirname, "..", "public");
	const source = readFileSync(join(dir, "views", "working-view.js"), "utf8"); // PR7-2 flip: view modules in public/views/
	assert.equal(source.includes("document"), false);
	assert.equal(source.includes("window"), false);
});

test("the page working text is a button controlling a detail panel before the dock", () => {
	const dir = join(import.meta.dirname, "..", "public");
	const html = readFileSync(join(dir, "index.html"), "utf8");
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
	const dir = join(import.meta.dirname, "..", "public");
	const appJs = readFileSync(join(dir, "app.js"), "utf8");
	assert.ok(appJs.includes("workingDetailText"), "app.js imports workingDetailText");
	const showAt = appJs.indexOf("showWorking(msg.working);");
	const detailAt = appJs.indexOf("showWorkingDetail(msg.workingDetail, !!workingText(msg.working));");
	assert.ok(showAt >= 0, "showWorking call present");
	assert.ok(detailAt > showAt, "showWorkingDetail follows showWorking");
	assert.ok(appJs.includes("if (msg.conversationId !== appState.viewConvId) { appState.viewConvId = msg.conversationId; resetWorkingTimer(); }"), "pinned chat-switch line unchanged");
});

test("app.css styles the working detail panel in the base rules and the last phone block", () => {
	const dir = join(import.meta.dirname, "..", "public");
	const css = readFileSync(join(dir, "app.css"), "utf8");
	assert.equal(css.split("@media (max-width: 760px)").length - 1, 2, "exactly two 760px blocks");
	assert.ok(css.includes("#workingdetail { width: calc(100% - 1.5rem); }"), "phone width rule present");
	const baseAt = css.indexOf("#workingdetail {");
	assert.ok(baseAt >= 0, "base #workingdetail rule present");
	assert.ok(css.slice(baseAt, css.indexOf("}", baseAt)).includes("max-width: var(--col)"), "base rule uses --col");
});
