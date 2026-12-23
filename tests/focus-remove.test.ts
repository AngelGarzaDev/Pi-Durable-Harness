// FOCUS-REMOVE (owner 2026-12-23: "Now let's remove the focus functionality."):
// the whole Focus mode feature is gone — absence pins against regression.
// Ordinary keyboard focus (element.focus(), :focus-visible, data-focus-key
// roving focus, the --focus token) is unrelated and must stay.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";

const read = (rel: string) => readFileSync(new URL(`../${rel}`, import.meta.url), "utf8");

const appJs = read("public/app.js");
const stateJs = read("public/state.js");
const indexHtml = read("public/index.html");
const appCss = read("public/app.css");

const featureTokens = [
	"focusbtn",
	"focusexit",
	"focusdot",
	"focus-view",
	"FOCUS_KEY",
	"pdw-focus-mode",
	"applyFocusMode",
	"updateFocusDot",
	"parseFocusMode",
	"backgroundWaitingCount",
	"escapeExitsFocus",
	"body.focus-mode",
	"focus-mode",
	"focus mode",
	".focus-dot",
	"focusMode",
	"savedFocusMode"
];

test("FOCUS-REMOVE: no focus-mode feature tokens left in the browser files", () => {
	for (const [name, src] of [
		["public/app.js", appJs],
		["public/state.js", stateJs],
		["public/index.html", indexHtml],
		["public/app.css", appCss]
	] as const) {
		for (const token of featureTokens) {
			assert.ok(!src.includes(token), `${name} must not contain "${token}" (Focus mode removed, FOCUS-REMOVE)`);
		}
	}
});

test("FOCUS-REMOVE: public/views/focus-view.js is gone", () => {
	assert.equal(existsSync(new URL("../public/views/focus-view.js", import.meta.url)), false, "focus-view.js deleted (FOCUS-REMOVE)");
});

test("FOCUS-REMOVE: unrelated keyboard-focus behaviour stays", () => {
	assert.ok(appCss.includes(":focus-visible"), "focus-visible styling is accessibility, not the feature");
	assert.match(appCss, /--focus:/, "--focus token stays");
	assert.ok(indexHtml.includes('id="chatpanelbtn"'), "chat panel button stays in the header");
	const kd = appJs.slice(appJs.indexOf('document.addEventListener("keydown"'));
	assert.ok(kd.includes("closeChatPanel(true)"), "Esc still closes the chat panel (keydown handler)");
	assert.ok(kd.includes("closeChatsDrawer(true)"), "Esc still closes the chats drawer (keydown handler)");
	assert.ok(appJs.includes("data-focus-key"), "chat-list roving focus (data-focus-key) stays");
});
