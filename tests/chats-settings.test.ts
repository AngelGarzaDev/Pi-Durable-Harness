// Chats column + Settings in the MA2 style (2026-12): ghost buttons, hairlines, quiet
// labels, switch checkboxes. Static checks on public/index.html; no behaviour change.
// 2026-12-10 settings polish (agent_c): the active nav item now uses the sidebar's accent
// tint (it was identical to hover), panel titles are readable instead of tiny uppercase
// eyebrows (h4 keeps the eyebrow style), form labels no longer hover-highlight as whole
// rows, and .muted finally has a colour rule (hints used to render at full strength).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
const css = readFileSync(new URL("../public/app.css", import.meta.url), "utf8");

test("the chats column keeps every control app.js uses", () => {
	const chats = html.slice(html.indexOf('<aside id="chats">'), html.indexOf("</aside>"));
	for (const id of ["newfolder", "new", "newmsg", "chatlist", "chatsearch", "branddot", "brandname", "sidefoot", "sideversion"]) assert.ok(chats.includes(`id="${id}"`), `#${id} is in the chats column`);
});

test("chat rows are ghost buttons; the active chat is an accent tint, not a bordered box", () => {
	assert.match(css, /#chats button\.chat:hover:not\(:disabled\) \{ background: var\(--ghost-hover\);/);
	assert.match(css, /#chats button\.chat\.active \{ background: var\(--accent-tint\); border-color: transparent;/);
	assert.doesNotMatch(css, /button\.chat\.active \{[^}]*box-shadow: inset 2px 0 0 var\(--accent\)/, "the inset bar is gone");
});

test("the hairline and ghost-hover tokens are shared from the root, not redefined per area", () => {
	assert.match(css, /--line: rgba\(255,255,255,\.07\);/);
	assert.match(css, /--ghost-hover: var\(--line\);/);
	assert.equal([...css.matchAll(/#main \{ --col: 48rem; --line:/g)].length, 0, "#main no longer redefines the tokens");
});

test("Settings nav items are ghost buttons; the active one is the sidebar accent tint, distinct from hover", () => {
	assert.match(css, /\.settings-nav button:hover:not\(:disabled\) \{ background: var\(--ghost-hover\); color: var\(--text\); \}/);
	assert.match(css, /\.settings-nav button\.active \{ background: var\(--accent-tint\); border-color: transparent; color: var\(--text\); font-weight: 600; \}/);
});

test("panel titles read as titles; subheads keep the quiet uppercase eyebrow style", () => {
	assert.match(css, /\.settings-panel h3 \{ font-size: var\(--fs-base\); font-weight: 600; color: var\(--text\);/);
	assert.match(css, /\.settings-panel h4 \{ margin: 1\.1rem 0 \.4rem; \}/, "PR8-1: h4 keeps only its margin; the eyebrow declarations now come from .overline on the h4 elements");
});

test("form rows do not hover-highlight, checkboxes are switches in both places, and labels align in two columns", () => {
	assert.doesNotMatch(css, /\.settings-form label:hover \{/);
	assert.match(css, /\.settings-form label \{ display: grid; grid-template-columns: minmax\(8\.5rem, 11rem\) minmax\(0, 1fr\);/);
	assert.match(css, /\.settings-form input\[type="checkbox"\], #chatpanel \.opt input\[type="checkbox"\],input\[type="checkbox"\]\.switch \{ appearance: none;/);
	assert.equal([...css.matchAll(/input\[type="checkbox"\]\.switch/g)].length, 5, "PR2-2 flip: the .switch selector is appended to all five grouped switch rules");
});

test(".muted is actually muted, once, app-wide", () => {
	assert.equal([...css.matchAll(/^\.muted \{ color: var\(--muted\); \}/gm)].length, 1);
});

test("the Settings dialog is full-viewport and scrolls the panel area inside it", () => {
	// Card 6B (PLAN D1): full-viewport replaces the size-to-panel capped dialog, so the old
	// calc(100dvh - 2rem) cap and the no-fixed-height pin flip to the exact full-viewport values.
	assert.match(css, /#globaldlg \{ width: 100vw; height: 100dvh; max-width: none; max-height: 100dvh; margin: 0; border-radius: 0;/);
	assert.doesNotMatch(css, /58rem/, "the old capped-width sizing is gone");
	assert.doesNotMatch(css, /#globaldlg \{[^}]*max-height: calc\(100dvh/, "no viewport-minus-margin cap remains");
	assert.match(css, /\.settings-body \{ display: flex; gap: 1\.35rem; flex: 1 1 auto; min-height: 0; \}/);
	assert.match(css, /\.settings-panels \{ flex: 1 1 auto; min-width: 0; min-height: 0; overflow-y: auto;/);
	assert.doesNotMatch(css, /max-height: 62vh/, "the old fixed 62vh panel cap is gone");
});

test("nav group headings are small faint eyebrows, Sign out pins to the nav bottom, and the unlock bar honours hidden", () => {
	assert.match(css, /\[hidden\] \{ display: none !important; \}/, "the unlock bar honours hidden via the global rule (narrower .unlockbar[hidden] removed 2026-12-18 FO T3)");
	assert.match(css, /\.settings-nav-heading \{ color: var\(--faint\); font-size: var\(--fs-xs\);/);
	assert.match(css, /#logout \{ margin-top: auto; \}/);
	const mobileStart = css.indexOf("@media (max-width: 760px)");
	assert.ok(mobileStart >= 0, "the 760px block exists");
	const mobile = css.slice(mobileStart, css.indexOf(".settings-panels", mobileStart));
	// Card 7A/D10: headings hide on narrow screens instead of flex-basis:100%,
	// which could not wrap the nowrap nav row.
	assert.match(mobile, /\.settings-nav-heading \{ display: none; \}/, "group headings hide on narrow screens (Card 7A/D10)");
	assert.match(mobile, /#logout \{ margin-left: auto; margin-top: 0; \}/, "Sign out moves to the row end on narrow screens");
});

test("the General form is a plain settings form, not the old boxed inline bar", () => {
	assert.doesNotMatch(css, /#settings \{[^}]*background: var\(--surface\);[^}]*border: 1px solid var\(--line\);/, "no box inside the panel");
	for (const id of ["model", "thinking", "limit", "maxturns"]) assert.ok(html.includes(`id="${id}"`), `#${id}`);
});

test("settings submit buttons are the accent primary, like New chat and Send", () => {
	assert.match(css, /\.settings-form button\[type="submit"\] \{ background: var\(--accent\); color: var\(--accent-ink\);/);
});

test("the Settings header is a slim bar with a hairline, like the main header", () => {
	assert.match(css, /\.settings-head \{[^}]*padding-bottom: \.7rem; border-bottom: 1px solid var\(--line\); \}/);
	assert.match(css, /dialog \{[^}]*border-radius: var\(--radius-lg\);/); // --radius-lg is the 12px token (the old literal-12px pin was stale on this branch; repointed for the Card 4B acceptance run)
});

test("Settings markup keeps every panel, nav button and form id, with Sign out at the nav bottom", () => {
	// Card 6B moves #logout from the dialog head to the bottom of the nav (PLAN D7); all ids stay.
	for (const section of ["general", "voice", "ai", "git", "machines", "mcp", "secrets", "about"]) {
		assert.ok(html.includes(`data-section="${section}"`), `nav: ${section}`);
		assert.ok(html.includes(`data-panel="${section}"`), `panel: ${section}`);
	}
	for (const id of ["globaldlg", "globalbtn", "globalclose", "logout", "settings", "audioform", "keyform", "gitremote", "mcpform", "secretsform", "unlockbar", "unlocktoken", "unlockchip"]) assert.ok(html.includes(`id="${id}"`), `#${id}`);
	const navStart = html.indexOf('<nav class="settings-nav"');
	const nav = html.slice(navStart, html.indexOf("</nav>", navStart));
	assert.ok(nav.includes('id="logout"'), "Sign out sits at the bottom of the settings nav");
	assert.ok(nav.indexOf('id="logout"') > nav.indexOf('data-section="about"'), "Sign out follows the last section button");
	const head = html.slice(html.indexOf('<div class="settings-head">'), html.indexOf('<p class="muted settings-intro">'));
	assert.doesNotMatch(head, /id="logout"/, "Sign out left the Settings header");
	// Card 4B: the lock chip lives in the Settings header (always visible), before Close.
	assert.ok(head.includes('id="unlockchip"') && head.indexOf('id="unlockchip"') < head.indexOf('id="globalclose"'), "the unlock chip sits in the Settings header, before Close (Card 4B)");
	assert.equal([...html.matchAll(/id="unlockchip"/g)].length, 1, "#unlockchip exists exactly once (Card 4B)");
	assert.match(css, /#unlockchip \{[^}]*background: var\(--surface-2\);/, "chip styles use existing tokens (Card 4B)");
});
