// A11y announcements/labels/dialogs (UI PR7-1): static pins on the page shell, app.css and app.js;
// live-region/screen-reader behaviour itself is not exercised here (no DOM execution).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
const css = readFileSync(new URL("../public/app.css", import.meta.url), "utf8");
const js = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
const stateJs = readFileSync(new URL("../public/state.js", import.meta.url), "utf8");
const confirmJs = readFileSync(new URL("../public/views/confirm-view.js", import.meta.url), "utf8");

const tagById = (id: string) => html.match(new RegExp(`<[^>]*id="${id}"[^>]*>`))?.[0] ?? "";

test("the page has a lang attribute and every form-status element carries role=status", () => {
	assert.ok(html.includes("<!doctype html>\n<html lang=\"en\">"), "html lang=en sits right after the doctype");
	const tags = [...html.matchAll(/<[^>]*\bform-status\b[^>]*>/g)].map((m) => m[0]);
	assert.equal(tags.length, 20, "20 form-status elements (GP4 adds githubpairmsg; Settings upload section removed 2026-12-20; SEARCH-SETTINGS adds searchmsg; PROV1 adds customprovmsg; TTS-VOICE-CLONE adds ttssamplemsg)");
	assert.equal(tags.filter((t) => t.includes('role="status"')).length, 20, "every form-status element has role=status");
	for (const t of tags) assert.ok(t.includes('data-tone="info"'), `form-status tag keeps data-tone before the appended role: ${t}`);
});

test("the four labelled controls name themselves in the shell", () => {
	assert.ok(tagById("msg").includes('aria-label="Message Pi Durable"'), "#msg names the composer");
	assert.ok(tagById("wsagents").includes('aria-labelledby="wsrules-h"'), "#wsagents is labelled by the rules heading");
	assert.equal(tagById("wsupload"), "", "Settings #wsupload removed (redundant with composer Attach)");
	assert.ok(tagById("attachfile").includes("multiple"), "composer Attach file input remains");
	assert.ok(tagById("voicekey").includes('aria-label="New Home Assistant key"'), "#voicekey names the new-key field");
	assert.ok(tagById("globalbtn").includes('aria-label="Settings for every chat"'), "#globalbtn names the global Settings button");
});

test("app.js labels the own-answer input, the folder actions button and the folder-row New chat plus", () => {
	assert.ok(js.includes('input.setAttribute("aria-label", "Your own answer");'), "the own-answer input is labelled at creation");
	assert.ok(js.includes('more.setAttribute("aria-label", "Folder actions for " + group.folder);'), "the folder more-button names its folder");
	assert.ok(js.includes('plus.setAttribute("aria-label", "New chat in " + group.folder);'), "the folder-row New chat plus names its folder (restored to the row 2026-12-19)");
});

test("sidebar dots are aria-hidden and their status folds into the owning button's aria-label", () => {
	assert.ok(!js.includes('dot.setAttribute("role", "status")'), "no dot carries a role=status setter");
	assert.ok(!js.includes('dot.setAttribute("aria-label"'), "no dot carries its own aria-label");
	assert.equal([...js.matchAll(/dot\.setAttribute\("aria-hidden", "true"\);/g)].length, 9, "all nine dots are aria-hidden (the collapsed-folder per-chat loop shares one setter across its working and attention icons, FOLDER-ACTIVITY)");
	assert.ok(js.includes('btn.setAttribute("aria-label", pair[0].title + ", " + att);'), "rail button folds attention into its label");
	assert.ok(js.includes('b.setAttribute("aria-label", c.title + ", " + att);'), "chat row folds attention into its label");
	assert.ok(js.includes('h.setAttribute("aria-label", (folderLabelText(group.folder) ?? "") + ", " + label);'), "folder header folds its activity into its label");
	assert.equal([...js.matchAll(/h\.setAttribute\("aria-label", \(folderLabelText\(group\.folder\) \?\? ""\) \+ ", " \+ label\);/g)].length, 1, "folder header folds per-chat attention and working into its label (one setter in the FOLDER-ACTIVITY loop)");
	assert.ok(js.includes('btn.setAttribute("aria-label", pair[0].title + ", " + wl);'), "rail button folds working into its label");
	assert.ok(js.includes('b.setAttribute("aria-label", c.title + ", " + wl);'), "chat row folds working into its label");
	assert.ok(js.includes('pair[0].title + ", " + "Last run failed'), "rail button folds failed into its label");
	assert.ok(js.includes('c.title + ", " + "Last run failed'), "chat row folds failed into its label");
	assert.ok(js.includes('pair[0].title + ", Unread"'), "rail button folds unread into its label");
	assert.ok(js.includes('c.title + ", Unread"'), "chat row folds unread into its label");
});

test("chat-panel tabs are wired to their panels", () => {
	assert.ok(html.includes('<nav class="chatpanel-tabs" aria-label="Chat panel sections" role="tablist">'), "the tabs nav is a tablist");
	for (const name of ["options", "instructions", "schedules", "usage"]) {
		assert.ok(html.includes(`id="chattab-${name}" aria-controls="chatpanel-${name}"`), `tab ${name} controls its panel`);
		assert.ok(html.includes(`id="chatpanel-${name}" aria-labelledby="chattab-${name}"`), `panel ${name} is labelled by its tab`);
	}
});

test("the notice announces and the confirm dialog describes its body", () => {
	assert.ok(tagById("notice").includes('role="status"'), "#notice is a status live region");
	assert.ok(html.includes('<dialog id="confirmdlg" aria-labelledby="confirmtitle" aria-describedby="confirmbody">'), "#confirmdlg describes its body");
	assert.ok(html.includes('<p id="confirmbody">'), "the confirm body paragraph carries the describedby id");
});

test("focus-visible covers run summaries, event pills and links", () => {
	assert.match(css, /^\.run-summary:focus-visible, details\.event-pill > summary:focus-visible, a:focus-visible \{ outline: none; box-shadow: var\(--focus\); \}/m);
});

test("PR8-3 (a) the dock announce live region is sr-only and renderDock announces newly pending items only", () => {
	const announceTag = tagById("dockannounce");
	assert.ok(announceTag.includes('class="sr-only"'), "#dockannounce is visually hidden");
	assert.ok(announceTag.includes('role="status"'), "#dockannounce is a status live region");
	assert.ok(announceTag.includes('aria-live="polite"'), "#dockannounce announces politely");
	assert.ok(html.indexOf('id="dockannounce"') < html.indexOf('<div id="dock" hidden>'), "#dockannounce sits immediately before #dock");
	assert.ok(css.includes(".sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0,0,0,0); white-space: nowrap; border: 0; }"), "the one-line .sr-only rule exists");
		// PR7-3 flip (same-strength): declaration moved app.js -> state.js; assert reads state.js text.
	assert.ok(stateJs.includes('const dockAnnounceEl = document.getElementById("dockannounce");'), "state.js reads #dockannounce");
		// PR7-3 flip: declaration moved app.js -> state.js.
	assert.ok(stateJs.includes("const announcedDockKeys = new Set();"), "announced dock keys are tracked beside dockEl (state.js)");
	assert.ok(js.includes("`q:${q.key}`"), "question keys are q:-prefixed");
	assert.ok(js.includes("`p:${p.key}`"), "push keys are p:-prefixed");
	assert.ok(js.includes("!answered.has(q.key)"), "answered questions are not pending");
	assert.ok(js.includes("!decided.has(p.key)"), "decided pushes are not pending");
	assert.ok(js.includes("for (const k of [...announcedDockKeys]) if (!pending.has(k)) announcedDockKeys.delete(k);"), "announced keys are pruned to the pending set");
	assert.ok(js.includes("`Waiting for you · ${N}: ${newly[0].text}`"), "the announce text is Waiting for you · N: summary");
	const dock = js.slice(js.indexOf("function renderDock("), js.indexOf("// Auto-scroll:"));
	assert.ok(!dock.includes(".focus()"), "renderDock never moves focus");
});

test("PR8-3 (b) the toast pill is aria-hidden and the polite/alert sr-only twins carry announcements", () => {
	const pill = tagById("toast");
	assert.ok(pill.includes('aria-hidden="true"'), "the visible pill is hidden from assistive tech");
	assert.ok(!pill.includes("role="), "the pill drops its role");
	assert.ok(!pill.includes("aria-live"), "the pill drops its live region");
	const polite = tagById("toastpolite");
	assert.ok(polite.includes('class="sr-only"') && polite.includes('role="status"'), "#toastpolite is the sr-only status twin");
	const alert = tagById("toastalert");
	assert.ok(alert.includes('class="sr-only"') && alert.includes('role="alert"'), "#toastalert is the sr-only alert twin");
	assert.ok(js.includes('createToastView(document.getElementById("toast"), undefined, { politeEl: document.getElementById("toastpolite"), alertEl: document.getElementById("toastalert") })'), "app.js wires both announcers into the toast view");
	assert.ok(js.includes("a stale sticky error toast does not follow"), "VF1 review: opening a chat hides a stale sticky error toast");
	assert.ok(js.includes("clears a stale sticky error toast"), "VF1 review: a new run or send hides a stale sticky error toast");
	assert.ok(js.split("toastView.hide()").length - 1 >= 3, "VF1 review: sticky toast dismissal is wired into chat-open, send and working flips");
});

test("PR8-3 (c) the folder menu is keyboard navigable from a single creation-site keydown listener", () => {
	assert.equal([...js.matchAll(/folderMenu\.addEventListener\("keydown"/g)].length, 1, "exactly one folderMenu keydown listener is registered");
	assert.ok(js.includes('folderMenu.addEventListener("keydown", (e) => {'), "the listener is on the folderMenu element");
	assert.ok(js.includes('e.key === "ArrowDown"'), "ArrowDown moves within the menu");
	assert.ok(js.includes('e.key === "ArrowUp"'), "ArrowUp moves within the menu");
	assert.ok(js.includes('e.key === "Home"'), "Home jumps to the first item");
	assert.ok(js.includes('e.key === "End"'), "End jumps to the last item");
	assert.ok(js.includes("folderMenu.querySelectorAll(\".folder-menu-item\")"), "items are queried fresh each event");
	// GUI audit flip (same strength): Tab closes and refocuses the trigger first, so the default Tab move continues from it instead of dropping focus to <body>.
	assert.ok(js.includes('if (e.key === "Tab") { closeOpenFolderMenu(true); return; }'), "Tab closes via the existing path, refocuses the trigger, without preventing default");
	assert.ok(js.includes('if (opening) (/** @type {HTMLElement | null} */ (folderMenu.querySelector(".folder-menu-item")))?.focus();'), "opening the menu focuses the first item (CJ2 flip: selector result JSDoc-cast)");
});

test("PR8-3 (d) chat-panel tabs use a roving tabindex with arrow/Home/End keys", () => {
	assert.ok(js.includes("b.tabIndex = selected ? 0 : -1;"), "setChatTab roves tabIndex");
	const tabs = js.slice(js.indexOf("function setChatTab(name)"), js.indexOf("const chatList"));
	assert.ok(tabs.includes('e.key === "ArrowRight"'), "ArrowRight moves to the next tab");
	assert.ok(tabs.includes('e.key === "ArrowLeft"'), "ArrowLeft moves to the previous tab");
	assert.ok(tabs.includes('e.key === "Home"'), "Home jumps to the first tab");
	assert.ok(tabs.includes('e.key === "End"'), "End jumps to the last tab");
	assert.ok(tabs.includes("setChatTab(target.dataset.chattab);"), "arrow navigation activates the target tab");
	assert.ok(tabs.includes("target.focus();"), "arrow navigation focuses the target tab");
	assert.ok(tagById("chattab-options").includes('aria-controls="chatpanel-options" tabindex="0"'), "the initially selected tab carries static tabindex=0 after aria-controls");
});

test("PR8-3 (e) both dialogs open through their guarded native showModal calls", () => {
	assert.match(js, /if \(!globalDlg\.open\) \{\s*globalDlg\.showModal\(\);/, "Settings opens via guarded globalDlg.showModal()");
	assert.match(confirmJs, /if \(!dialog\.open\) dialog\.showModal\(\);/, "the confirm dialog opens via guarded dialog.showModal()");
});

test("Escape from the attach menu and opening Settings return focus", () => {
	assert.ok(js.includes('if (e.key === "Escape" && !attachMenu.hidden) { closeAttachMenu(); document.getElementById("attach").focus(); }'), "attach Escape returns focus to #attach");
	const openSettings = js.slice(js.indexOf("function openSettings()"), js.indexOf('document.getElementById("globalbtn").onclick'));
	assert.ok(openSettings.includes('document.getElementById("globalclose")?.focus();'), "openSettings focuses the Close button");
	assert.ok(openSettings.indexOf("globalclose") > openSettings.indexOf('ws.send(JSON.stringify({ type: "api-keys-get" }))'), "the focus lands after the guarded showModal block");
});
