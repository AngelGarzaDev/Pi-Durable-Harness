// GUI audit smalls (G2): notify permission revert, login double-submit + labels, Settings
// dirty-close guard, settings-nav aria-current, splitter/textarea focus visibility, debug switch.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");
const app = read("public/app.js");
const css = read("public/app.css");
const html = read("public/index.html");
const loginJs = read("public/login.js");
const loginHtml = read("public/login.html");

test("notify toggle reverts checkbox and pref when permission is denied, dismissed, or the request rejects", () => {
	assert.match(app, /const revertNotify = \(\) => \{ if \(!notifyBox\.checked\) return; notifyBox\.checked = false; tryLocalSet\("pdw\.notify", "0"\); \};/);
	assert.match(app, /if \(p !== "granted"\) \{ revertNotify\(\); toast\("Browser notifications stay off until permission is granted\.", "warn"\); \}/);
	assert.match(app, /\}, \(\) => \{ revertNotify\(\); toast\("Browser notifications could not be requested in this browser\.", "warn"\); \}\);/, "a rejected requestPermission is handled, not an unhandled rejection");
	assert.match(app, /\} else if \(Notification\.permission === "denied"\) \{\s*revertNotify\(\);/);
});

test("renderChats preserves keyboard focus across its rebuild via stable data-focus-keys", () => {
	assert.match(app, /const restoreFocusKey = activeEl instanceof HTMLElement && chatList\.contains\(activeEl\) \? activeEl\.dataset\.focusKey \?\? null : null;/);
	assert.match(app, /if \(candidate\.dataset\.focusKey === restoreFocusKey\) \{ candidate\.focus\(\); return; \}/);
	assert.match(app, /b\.dataset\.focusKey = "chat:" \+ c\.id;/, "chat rows carry a stable key");
	assert.match(app, /h\.dataset\.focusKey = "folder:" \+ group\.folder;/, "folder headers carry a stable key");
	assert.match(app, /item\.dataset\.focusKey = "more:" \+ group\.folder;/, "menu items restore focus to their trigger (the menu rebuilds closed)");
	const restores = app.match(/restoreListFocus\(\);/g) ?? [];
	assert.equal(restores.length, 2, "both return paths (rail and normal) restore focus");
});

test("login: a second submit while one is in flight is ignored", () => {
	assert.match(loginJs, /let signingIn = false;/);
	assert.match(loginJs, /if \(signingIn\) return;\s*signingIn = true;/);
	assert.match(loginJs, /signingIn = false;\s*\};/, "the guard releases when the attempt settles");
});

test("login page: the token input has a real label and the message region is a live status", () => {
	assert.match(loginHtml, /<label for="token">Access token<\/label>/);
	assert.match(loginHtml, /<p id="msg" role="status" aria-live="polite"><\/p>/);
});

test("settings dialog: closing with dirty folder forms asks first and discards by reloading", () => {
	assert.match(app, /function wsFormsDirty\(\) \{\s*return appState\.wsFormSnapshot !== null && wsFormValues\(\) !== appState\.wsFormSnapshot;\s*\}/);
	assert.match(app, /async function closeSettingsWithDirtyGuard\(\) \{/);
	assert.match(app, /confirmAction\(\{ title: "Discard unsaved folder changes\?"/);
	assert.match(app, /if \(appState\.wsFolder\) loadWorkspace\(appState\.wsFolder\);/, "confirming reloads the folder so abandoned edits do not linger");
	assert.match(app, /globalDlg\.addEventListener\("cancel", \(e\) => \{\s*if \(!wsFormsDirty\(\)\) return;/);
	assert.match(app, /e\.preventDefault\(\); \/\/ dirty: the guard above decides/);
	assert.match(app, /document\.getElementById\("globalclose"\)\.onclick = \(\) => void closeSettingsWithDirtyGuard\(\);/);
	assert.doesNotMatch(app, /document\.getElementById\("(globalclose|wsclose)"\)\.onclick = \(\) => globalDlg\.close\(\);/, "no close button bypasses the guard");
});

test("settings nav: aria-current mirrors the active section button", () => {
	assert.match(html, /data-section="general" class="active" aria-current="page"/, "the initially active section carries aria-current in markup");
	assert.match(app, /if \(b\.classList\.contains\("active"\)\) b\.setAttribute\("aria-current", "page"\);/);
	assert.match(app, /else b\.removeAttribute\("aria-current"\);/);
});

test("focus visibility: splitter keeps a real outline, dialog textareas get the shared focus ring", () => {
	assert.match(css, /#chatsplit:focus-visible \{ outline: 2px solid var\(--accent\); outline-offset: -2px; \}/);
	assert.doesNotMatch(css, /#chatsplit:focus-visible \{ outline: none; \}/);
	assert.match(css, /dialog textarea:focus \{ outline: none; border-color: var\(--accent\); box-shadow: var\(--focus\); \}/);
});

test("debug toggle is drawn as a switch like its sibling checkboxes; dialog height uses dvh", () => {
	assert.match(html, /<input type="checkbox" id="debugmetrics" class="switch">/);
	assert.match(css, /max-height: 88dvh;/);
	assert.doesNotMatch(css, /max-height: 88vh;/);
});
