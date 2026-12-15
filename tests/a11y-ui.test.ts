// A11y announcements/labels/dialogs (UI PR7-1): static pins on the page shell, app.css and app.js;
// live-region/screen-reader behaviour itself is not exercised here (no DOM execution).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
const css = readFileSync(new URL("../public/app.css", import.meta.url), "utf8");
const js = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");

const tagById = (id: string) => html.match(new RegExp(`<[^>]*id="${id}"[^>]*>`))?.[0] ?? "";

test("the page has a lang attribute and every form-status element carries role=status", () => {
	assert.ok(html.includes("<!doctype html>\n<html lang=\"en\">"), "html lang=en sits right after the doctype");
	const tags = [...html.matchAll(/<[^>]*\bform-status\b[^>]*>/g)].map((m) => m[0]);
	assert.equal(tags.length, 17, "17 form-status elements");
	assert.equal(tags.filter((t) => t.includes('role="status"')).length, 17, "every form-status element has role=status");
	for (const t of tags) assert.ok(t.includes('data-tone="info"'), `form-status tag keeps data-tone before the appended role: ${t}`);
});

test("the five labelled controls name themselves in the shell", () => {
	assert.ok(tagById("msg").includes('aria-label="Message Pi Durable"'), "#msg names the composer");
	assert.ok(tagById("wsagents").includes('aria-labelledby="wsrules-h"'), "#wsagents is labelled by the rules heading");
	assert.ok(tagById("wsupload").includes('aria-label="Upload files to this folder"'), "#wsupload names the file input");
	assert.ok(tagById("voicekey").includes('aria-label="New Home Assistant key"'), "#voicekey names the new-key field");
	assert.ok(tagById("globalbtn").includes('aria-label="Settings for every chat"'), "#globalbtn names the global Settings button");
});

test("app.js labels the own-answer input and the folder actions button", () => {
	assert.ok(js.includes('input.setAttribute("aria-label", "Your own answer");'), "the own-answer input is labelled at creation");
	assert.ok(js.includes('more.setAttribute("aria-label", "Folder actions for " + group.folder);'), "the folder more-button names its folder");
});

test("sidebar dots are aria-hidden and their status folds into the owning button's aria-label", () => {
	assert.ok(!js.includes('dot.setAttribute("role", "status")'), "no dot carries a role=status setter");
	assert.ok(!js.includes('dot.setAttribute("aria-label"'), "no dot carries its own aria-label");
	assert.equal([...js.matchAll(/dot\.setAttribute\("aria-hidden", "true"\);/g)].length, 10, "all ten dots are aria-hidden");
	assert.ok(js.includes('btn.setAttribute("aria-label", pair[0].title + ", " + att);'), "rail button folds attention into its label");
	assert.ok(js.includes('b.setAttribute("aria-label", c.title + ", " + att);'), "chat row folds attention into its label");
	assert.ok(js.includes('h.setAttribute("aria-label", folderLabel(group.folder) + ", " + label);'), "folder header folds its activity into its label");
	assert.equal([...js.matchAll(/h\.setAttribute\("aria-label", folderLabel\(group\.folder\) \+ ", " \+ label\);/g)].length, 2, "folder header folds both attention and working into its label");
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

test("Escape from the attach menu and opening Settings return focus", () => {
	assert.ok(js.includes('if (e.key === "Escape" && !attachMenu.hidden) { closeAttachMenu(); document.getElementById("attach").focus(); }'), "attach Escape returns focus to #attach");
	const openSettings = js.slice(js.indexOf("function openSettings()"), js.indexOf('document.getElementById("globalbtn").onclick'));
	assert.ok(openSettings.includes('document.getElementById("globalclose")?.focus();'), "openSettings focuses the Close button");
	assert.ok(openSettings.indexOf("globalclose") > openSettings.indexOf('ws.send(JSON.stringify({ type: "api-keys-get" }))'), "the focus lands after the guarded showModal block");
});
