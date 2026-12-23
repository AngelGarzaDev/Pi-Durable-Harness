// Focus mode (public/views/focus-view.js): parse the saved per-browser preference, count background
// chats waiting for the user (the exit button's dot, since the sidebar is hidden), and decide
// when Esc may exit. Wiring (button, Ctrl+., restore on load, PUBLIC_FILES, CSS) asserted here
// too; the served check runs in tests/static-files.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
// @ts-expect-error browser module, plain JS
import { FOCUS_KEY, parseFocusMode, backgroundWaitingCount, escapeExitsFocus } from "../public/views/focus-view.js";

const attention = {
	"1": { questions: [{ id: "q1" }], pushes: [] },
	"2": { questions: [], pushes: [{ id: "p1" }] },
	"3": { questions: [], pushes: [] },
	"4": null,
};

test("parse: only the saved \"1\" turns focus mode on", () => {
	assert.equal(parseFocusMode("1"), true);
	for (const raw of ["0", "", "true", " 1", null, undefined, 1]) {
		assert.equal(parseFocusMode(raw), false, String(raw));
	}
	assert.equal(FOCUS_KEY, "pdw-focus-mode");
});

test("waiting count: background chats with a parked question or push, open chat excluded", () => {
	assert.equal(backgroundWaitingCount(attention, 1), 1);
	assert.equal(backgroundWaitingCount(attention, "2"), 1, "string open id excludes the same chat");
	assert.equal(backgroundWaitingCount(attention, null), 2);
	assert.equal(backgroundWaitingCount(attention, 99), 2);
});

test("waiting count: malformed maps count nothing", () => {
	for (const bad of [null, undefined, [], "x", 42]) {
		assert.equal(backgroundWaitingCount(bad, 1), 0, String(bad));
	}
	assert.equal(backgroundWaitingCount({ "5": { questions: "nope" } }, 1), 0);
});

test("escape: exits only from no-owner focus (never a field, select, editable, or open dialog)", () => {
	assert.equal(escapeExitsFocus({ key: "Escape", tagName: "BODY" }), true);
	assert.equal(escapeExitsFocus({ key: "Escape", tagName: "BUTTON" }), true);
	assert.equal(escapeExitsFocus({ key: "Escape", tagName: "TEXTAREA" }), false);
	assert.equal(escapeExitsFocus({ key: "Escape", tagName: "input" }), false);
	assert.equal(escapeExitsFocus({ key: "Escape", tagName: "SELECT" }), false);
	assert.equal(escapeExitsFocus({ key: "Escape", tagName: "DIV", contentEditable: true }), false);
	assert.equal(escapeExitsFocus({ key: "Escape", tagName: "BODY", dialogOpen: true }), false);
	assert.equal(escapeExitsFocus({ key: "Enter", tagName: "BODY" }), false);
	assert.equal(escapeExitsFocus(null), false);
	assert.equal(escapeExitsFocus(undefined), false);
});

test("wiring: app.js toggles and restores focus mode, the exit dot follows the attention map", () => {
	const root = join(import.meta.dirname, "..");
	const js = readFileSync(join(root, "public/app.js"), "utf8");
	const server = readFileSync(join(root, "src/server.ts"), "utf8");
	const html = readFileSync(join(root, "public/index.html"), "utf8");
	const css = readFileSync(join(root, "public/app.css"), "utf8");
	// PR7-2 flip (same-strength): view modules moved to public/views/; app.js spec is ./views/<name>.js.
	assert.match(js, /from "\.\/views\/focus-view\.js"/);
	assert.match(js, /classList\.toggle\("focus-mode", on\)/);
	assert.match(js, /localStorage\.setItem\(FOCUS_KEY, on \? "1" : "0"\)/, "the choice is saved in this browser only");
	assert.match(js, /applyFocusMode\(appState.savedFocusMode, false\)/, "a saved focus mode is restored on load");
	assert.match(js, /e\.key === "\." && e\.ctrlKey/, "Ctrl+. toggles from anywhere (except an open dialog)");
	assert.match(js, /backgroundWaitingCount\(appState.attentionById, appState.openId\)/);
	assert.match(js, /updateFocusDot\(\);/, "renderChats refreshes the exit button's waiting dot");
	// PR7-1 flip: PUBLIC_FILES is built from disk at startup; served-ness is pinned behaviourally in tests/static-files.test.ts (same-strength central coverage).
	assert.match(html, /id="focusbtn"/);
	assert.match(html, /id="focusexit"/);
	assert.match(html, /id="focusdot"/);
	assert.match(css, /body\.focus-mode #chats, body\.focus-mode #chatsplit \{ display: none; \}/, "focus mode hides the chats column");
	assert.match(css, /body\.focus-mode #top \{ height: auto;[^}]*justify-content: flex-end; \}/, "focus mode keeps a slim header bar for the Show filter (WA-POLISH item 13)");
	assert.match(css, /body\.focus-mode #top > :not\(#showfilter\) \{ display: none; \}/, "only the Show filter stays in the focus-mode header");
	assert.match(css, /body\.focus-mode #main \{ --col: 64rem; \}/, "the transcript column widens in focus mode");
	assert.match(js, /if \(on\) \{ closeChatPanel\(false\); closeChatsDrawer\(false\); \}/, "entering focus mode also closes the phone chats drawer (Phase 7 Card 7B)");
});
