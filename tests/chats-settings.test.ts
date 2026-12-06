// Chats column + Settings in the MA2 style (2026-12): ghost buttons, hairlines, quiet
// labels, switch checkboxes. Static checks on public/index.html; no behaviour change.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");

test("the chats column keeps every control app.js uses", () => {
	const chats = html.slice(html.indexOf('<aside id="chats">'), html.indexOf("</aside>"));
	for (const id of ["newfolder", "new", "newmsg", "chatlist"]) assert.ok(chats.includes(`id="${id}"`), `#${id} is in the chats column`);
});

test("chat rows are ghost buttons; the active chat is an accent tint, not a bordered box", () => {
	assert.match(html, /#chats button\.chat:hover:not\(:disabled\) \{ background: var\(--ghost-hover\);/);
	assert.match(html, /#chats button\.chat\.active \{ background: rgba\(122, 162, 247, \.14\); border-color: transparent;/);
	assert.doesNotMatch(html, /button\.chat\.active \{[^}]*box-shadow: inset 2px 0 0 var\(--accent\)/, "the inset bar is gone");
});

test("the hairline and ghost-hover tokens are shared from the root, not redefined per area", () => {
	assert.match(html, /--line: rgba\(255, 255, 255, \.07\); --ghost-hover: rgba\(255, 255, 255, \.06\);/);
	assert.equal([...html.matchAll(/#main \{ --col: 48rem; --line:/g)].length, 0, "#main no longer redefines the tokens");
});

test("Settings nav items are ghost buttons with a quiet active state", () => {
	assert.match(html, /\.settings-nav button:hover:not\(:disabled\) \{ background: var\(--ghost-hover\); color: var\(--text\); \}/);
	assert.match(html, /\.settings-nav button\.active \{ background: var\(--ghost-hover\); border-color: transparent; color: var\(--text\); \}/);
});

test("panel headings read as quiet uppercase labels, like the Chat options popover", () => {
	assert.match(html, /\.settings-panel h3 \{ font-size: \.7rem; font-weight: 600; letter-spacing: \.08em; text-transform: uppercase; color: var\(--muted\);/);
});

test("form rows hover like the popover rows, and checkboxes are switches in both places", () => {
	assert.match(html, /\.settings-form label:hover \{ background: var\(--ghost-hover\); \}/);
	assert.match(html, /\.settings-form input\[type="checkbox"\], #chatsettings \.opt input\[type="checkbox"\] \{ appearance: none;/);
	assert.equal([...html.matchAll(/#chatsettings \.opt input\[type="checkbox"\] \{ appearance: none;/g)].length, 1, "the switch rule exists once, shared");
});

test("the Settings header is a slim bar with a hairline, like the main header", () => {
	assert.match(html, /\.settings-head \{[^}]*padding-bottom: \.6rem; border-bottom: 1px solid var\(--line\); \}/);
	assert.match(html, /dialog \{[^}]*border-radius: 12px;/);
});

test("Settings markup is unchanged: every panel, nav button and form id is still there", () => {
	for (const section of ["general", "voice", "ai", "git", "machines", "mcp", "secrets", "about"]) {
		assert.ok(html.includes(`data-section="${section}"`), `nav: ${section}`);
		assert.ok(html.includes(`data-panel="${section}"`), `panel: ${section}`);
	}
	for (const id of ["globaldlg", "globalbtn", "globalclose", "logout", "settings", "audioform", "keyform", "gitremote", "mcpform", "secretsform", "unlockbar", "unlocktoken"]) assert.ok(html.includes(`id="${id}"`), `#${id}`);
});
