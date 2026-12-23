// Phone chrome (GUI Phase 7, Cards 7A+7B): 44px touch targets, a touch-visible
// chat-delete, the hidden settings-nav headings / splitter, and safe-area
// insets at <=760px only (7A); the chats drawer, dvh shell and rail completion
// at <=760px, with the app.js drawer wiring (7B). Static pins on public/app.css
// + public/index.html + public/app.js; desktop rules are untouched by 7A and
// the drawer is phone-only by 7B.
import { test } from "node:test";
import assert from "node:assert/strict";
import { last760Inner, mediaBlockInner, readPublic, rulesOf } from "./helpers/ui-source.ts";

const css = readPublic("app.css");
const html = readPublic("index.html");
const js = readPublic("app.js");
const stateJs = readPublic("state.js");
const loginHtml = readPublic("login.html");

// mediaBlockInner/rulesOf/last760Inner: shared helpers in tests/helpers/ui-source.ts (FO T5).

const lastInner = last760Inner(css);
const lastRules = rulesOf(lastInner);
// Every selector (comma-split) that carries min-height: 44px in the last block.
const tallSelectors = lastRules
	.filter((r) => /min-height:\s*44px/.test(r.body))
	.flatMap((r) => r.selector.split(",").map((s) => s.trim()));

test("the viewport meta opts into safe-area cover (D7)", () => {
	assert.ok(html.includes('content="width=device-width, initial-scale=1, viewport-fit=cover"'), "viewport-fit=cover on the meta line");
});

test("every D8 touch target carries min-height: 44px in the last 760px block", () => {
	for (const sel of [
		"#top .ghost",
		"#chatsbtn",
		"#chatsclose",
		"#chatsearch",
		"#newfolder",
		"#new",
		"#notifybar button",
		"#chats button.chat",
		"#chats button.folder",
		"#chats button.chat-more",
		"#sidefoot #globalbtn",
		"#f button",
		"#dock button",
		".settings-nav button:not(.linkish)",
		".chatpanel-tabs button",
		"#chatpanelclose",
		"#chatpanel .opt",
		".run-summary",
		"details.tool > summary",
		"details.event-pill > summary",
		// PR7-2: settings/dialog/sched/folder-menu/chatpanel-foot targets join the grouped 44px rule.
		".settings-form button",
		'.settings-form input:not([type="checkbox"])',
		".settings-form select",
		"#unlockchip",
		"#wsfooter button",
		"#confirmdlg button",
		"#instrform button",
		"#schedform button",
		".sched-row .sched-actions button",
		".folder-menu-item",
		"#chatpanel .chatpanel-foot button",
		".entry-actions button",
		// 2026-12-18 mobile audit: visible phone controls Phase 7 missed join the grouped rule.
		"#focusexit",
		"#globalclose",
		"#subagentparent",
		"#updatereload",
		".uploadcancel",
		"#workingtext:not(:disabled)",
		"#chatpanel select",
		".sched-wd label",
		".codewrap .copy",
	]) {
		assert.ok(tallSelectors.includes(sel), `${sel} has min-height: 44px at <=760px`);
	}
	// Both folder-row buttons share .folder-plus in app.js: the New chat plus (restored
	// to the row 2026-12-19, out of the Folder actions menu) and the Folder actions
	// button. Row gear/pin buttons were removed 2026-12-18 (pin/unpin is a menu item,
	// covered by .folder-menu-item).
	assert.ok(
		tallSelectors.includes("#chats button.folder-plus"),
		"the folder-row .folder-plus buttons (New chat plus and Folder actions) are 44px via .folder-plus",
	);
	// 44px sizing: the grouped rule + chat-del inside the last 760px block, plus the
	// coarse-pointer Show filter buttons (WA-POLISH item 13: 44px coarse / 36px mouse).
	assert.equal([...css.matchAll(/min-height:\s*44px/g)].length, 3, "no 44px sizing outside the phone block except the coarse-pointer Show filter");
});

test("the recorded exceptions carry no 44px sizing in the last 760px block", () => {
	// Strip :not(...) first: the exclusion names .linkish only to
	// keep it out, so judge what each selector actually targets.
	const targets = tallSelectors.map((s) => s.replace(/:not\([^)]*\)/g, "")).join("\n");
	// .codewrap left this list 2026-12-18: the code Copy button is now touch-visible
	// (@media hover:none) and 44px on phone, like chat-delete — it was hover-only before.
	for (const exception of [".linkish", ".rail-chat", "#railnew", "#railbtn"]) {
		assert.ok(!targets.includes(exception), `${exception} is not a 44px target`);
	}
});

test("chat-delete is visible and 44px on touch (D9), and the splitter hides (D11)", () => {
	const del = lastRules.find((r) => r.selector.split(",").map((s) => s.trim()).includes("#chats button.chat-del"));
	assert.ok(del, "a #chats button.chat-del rule exists in the last 760px block");
	assert.match(del.body, /opacity:\s*1/, "chat-del is opacity: 1 on touch, beating the hover-only base rule");
	assert.match(del.body, /min-width:\s*44px/, "chat-del min-width: 44px");
	assert.match(del.body, /min-height:\s*44px/, "chat-del min-height: 44px");
	assert.ok(lastInner.includes("#chatsplit { display: none; }"), "#chatsplit is hidden at <=760px");
});

test("settings-nav headings hide instead of spanning the row (D10) and safe areas apply (D7)", () => {
	// D10 lives in the settings (first) 760px block, where flex-basis was.
	const settingsInner = mediaBlockInner(css, css.indexOf("@media (max-width: 760px)"));
	assert.ok(settingsInner.includes(".settings-nav-heading { display: none; }"), "headings display: none at <=760px");
	assert.ok(!settingsInner.includes("flex-basis: 100%"), "the old flex-basis: 100% pin is gone");
	assert.ok(css.includes("env(safe-area-inset-"), "env(safe-area-inset- is used");
	assert.ok(lastInner.includes("padding: env(safe-area-inset-top)"), "#top top padding takes the top inset");
	assert.ok(lastInner.includes("margin-bottom: calc(.7rem + env(safe-area-inset-bottom))"), "#actions bottom margin takes the bottom inset");
});

test("the chats drawer toggle and close exist once, in the right places (7B markup)", () => {
	assert.equal([...html.matchAll(/id="chatsbtn"/g)].length, 1, "#chatsbtn occurs exactly once");
	assert.equal([...html.matchAll(/id="chatsclose"/g)].length, 1, "#chatsclose occurs exactly once");
	const topAt = html.indexOf('id="top"');
	const btnAt = html.indexOf('id="chatsbtn"');
	const crumbAt = html.indexOf('id="crumb"');
	assert.ok(topAt >= 0 && btnAt > topAt && crumbAt > btnAt, "#chatsbtn is the first control in #top, before #crumb");
	assert.match(html, /<button type="button" id="chatsbtn" class="ghost btn-ghost" aria-expanded="false" aria-controls="chats" aria-label="Chats"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16"\/><\/svg><\/button>/);
	const brand = html.slice(html.indexOf('id="brandrow"'), html.indexOf('id="chatsearch"'));
	assert.ok(brand.includes('id="chatsclose"'), "#chatsclose sits in the brand row inside #chats");
});

test("the phone chats drawer and dvh shell CSS live in the last 760px block (7B D2/D5/D6)", () => {
	const rule = (sel: string) => lastRules.find((r) => r.selector.split(",").map((s) => s.trim()).includes(sel));
	const chatsBase = rule("#chats");
	assert.ok(chatsBase && /display:\s*none/.test(chatsBase.body), "#chats is display:none by default on phone (no 40vh stack)");
	const drawer = rule("body.chats-open #chats");
	assert.ok(drawer, "body.chats-open #chats rule exists");
	assert.match(drawer.body, /display:\s*flex/, "open drawer displays as the flex column");
	assert.match(drawer.body, /position:\s*fixed/, "drawer is fixed");
	assert.match(drawer.body, /width:\s*min\(320px, 85vw\) !important/, "drawer width beats the JS inline width");
	assert.match(drawer.body, /z-index:\s*35/, "drawer stacks below the chat panel (40)");
	assert.match(drawer.body, /height:\s*100dvh/, "drawer is full-height");
	assert.match(drawer.body, /env\(safe-area-inset-bottom\)/, "drawer bottom takes the safe-area inset");
	assert.ok(lastInner.includes("height: 100dvh"), "dvh shell height in the block");
	assert.ok(lastInner.includes("overflow: hidden"), "the phone body does not page-scroll in the shell");
	const main = rule("#main");
	assert.ok(main && /min-height:\s*0/.test(main.body), "#main min-height: 0 in the shell");
	const transcript = rule("#transcript");
	assert.ok(transcript && /min-height:\s*0/.test(transcript.body), "#transcript min-height: 0 (internal scroll, pinned composer)");
	const crumb = rule("#crumb");
	assert.ok(crumb && /display:\s*none/.test(crumb.body), "#crumb hides on phone to pay for the toggle");
	for (const sel of [
		"body.chats-rail #chats #brandname",
		"body.chats-rail #chats #chatsearch",
		"body.chats-rail #chats #newfolder",
		"body.chats-rail #chats #new",
		"body.chats-rail #chats #newmsg",
		"body.chats-rail #chats #notifybar",
		"body.chats-rail #chats #sideversion",
		"body.chats-rail #chats #sidefoot #globalbtn span",
	]) {
		assert.ok(rule(sel), `${sel} is restored under a persisted rail on phone (D5)`);
	}
	const railnew = rule("body.chats-rail #railnew");
	assert.ok(railnew && /display:\s*none/.test(railnew.body), "#railnew hides on phone even when railed");
	const brandrow = rule("body.chats-rail #chats #brandrow");
	assert.ok(brandrow && /justify-content:\s*flex-start/.test(brandrow.body), "rail brandrow centering does not leak into the phone drawer");
	const sidefoot = rule("body.chats-rail #chats #sidefoot");
	assert.ok(sidefoot && /justify-content:\s*space-between/.test(sidefoot.body), "rail sidefoot centering does not leak into the phone drawer");
});

test("app.js wires the chats drawer: phoneMq, Esc order, outside-tap, select-closes (7B)", () => {
		// PR7-3 flip (same-strength): declaration moved app.js -> state.js; assert reads state.js text.
	assert.equal([...stateJs.matchAll(/matchMedia/g)].length, 1, "exactly one matchMedia helper (state.js)");
	assert.match(stateJs, /const phoneMq = window\.matchMedia\("\(max-width: 760px\)"\);/);
	assert.match(js, /function openChatsDrawer\(\) \{\s*if \(!phoneMq\.matches\) return;\s*if \(!panelEl\.hidden\) closeChatPanel\(false\);/, "openChatsDrawer guards on phone width and closes the chat panel first");
	assert.match(js, /function closeChatsDrawer\(restoreFocus = true\) \{/);
	assert.match(js, /chatsBtn\.onclick = \(\) => \{ if \(document\.body\.classList\.contains\("chats-open"\)\) closeChatsDrawer\(true\); else openChatsDrawer\(\); \};/, "the toggle opens/closes with focus restore");
	assert.match(js, /body\.classList\.add\("chats-open"\)/, "opening adds the drawer class");
	assert.match(js, /chatsClose\.focus\(\)/, "opening focuses the in-drawer Close button");
	const kd = js.slice(js.indexOf('document.addEventListener("keydown"'));
	const cpEsc = kd.indexOf("closeChatPanel(true)");
	const cdEsc = kd.indexOf("closeChatsDrawer(true)");
	const ctrlDot = kd.indexOf('e.key === "."');
	assert.ok(cpEsc >= 0 && cdEsc > cpEsc && ctrlDot > cdEsc, "drawer Esc comes after chatpanel Esc and before Ctrl+.");
	assert.match(js, /if \(phoneMq\.matches\) openChatsDrawer\(\);/, "Ctrl+K opens the drawer on phone");
	assert.match(js, /!chatsEl\.contains\(\/\*\* @type \{Node\} \*\/ \(e\.target\)\) && e\.target !== chatsBtn && !chatsBtn\.contains\(\/\*\* @type \{Node\} \*\/ \(e\.target\)\)/, "outside-tap exemptions: #chats, the toggle, and dialogs (CJ2 flip: e.target Node-casts)");
	assert.equal([...js.matchAll(/closeChatsDrawer\(false\)/g)].length, 9, "closeChatsDrawer(false) at openChatPanel, rail row, chat row, search Enter, focus mode, outside-click, openSettings (PR7-2), #new handler (PR7-2), folder-row New chat plus (2026-12-19 flip: back on the row, was the folder-menu New chat (PR8-3); row plus removed 2026-12-18, restored 2026-12-19)");
	assert.match(js, /if \(appState\.railOn && !phoneMq\.matches\) \{/); // PR7-3 flip: railOn is appState.*
	assert.equal([...js.matchAll(/if \(phoneMq\.matches\) return;/g)].length, 2, "both splitter handlers bail on phone");
});

test("PR7-2 phone safe-area extensions, header chip and grouped min-width (last 760px block)", () => {
	const rule = (sel: string) => lastRules.find((r) => r.selector.split(",").map((s) => s.trim()).includes(sel));
	const grouped = rule(".folder-menu-item");
	assert.ok(grouped && /min-width:\s*44px/.test(grouped.body), "grouped 44px rule gains min-width: 44px");
	const top = rule("#top");
	assert.ok(top && /height:\s*auto/.test(top.body) && top.body.includes("min-height: calc(3.25rem + env(safe-area-inset-top))"), "#top height:auto + safe-area min-height, pinned padding substring kept");
	const chipbtn = rule("#top .chipbtn");
	assert.ok(chipbtn && /min-width:\s*0/.test(chipbtn.body) && chipbtn.body.includes("max-width: 38vw") && /overflow:\s*hidden/.test(chipbtn.body) && /text-overflow:\s*ellipsis/.test(chipbtn.body), "#top .chipbtn shrinks/ellipsises on phone");
	const drawer = rule("body.chats-open #chats");
	assert.ok(drawer && drawer.body.includes("padding-top: env(safe-area-inset-top)"), "drawer padding-top takes the top inset");
	const panel = rule("body.chats-open #chatpanel");
	assert.ok(panel && panel.body.includes("padding-top: calc(1rem + env(safe-area-inset-top))") && panel.body.includes("padding-bottom: env(safe-area-inset-bottom)"), "#chatpanel safe-area padding (top calc + bottom env)");
	assert.ok(lastInner.includes("padding-top: calc(.85rem + env(safe-area-inset-top))"), "#globaldlg top padding takes the top inset (last block only)");
	assert.ok(lastInner.includes("padding-bottom: calc(.75rem + env(safe-area-inset-bottom))"), "#wsfooter bottom padding takes the bottom inset");
	assert.ok(lastInner.includes("top: calc(.55rem + env(safe-area-inset-top))"), "#focusexit top takes the top inset");
	const barTools = rule(".bar-tools");
	assert.ok(barTools && /flex-wrap:\s*wrap/.test(barTools.body), ".bar-tools wraps on phone");
});

test("mobile audit 2026-12-18: touch-visible code Copy, no iOS zoom, wrapping header, full-opacity focus exit, 44px login", () => {
	const rule = (sel: string) => lastRules.find((r) => r.selector.split(",").map((s) => s.trim()).includes(sel));
	// The code Copy button was opacity:0 until hover with no touch reveal (unlike .entry-actions).
	// Cascade pin (reviewer HIGH 2026-12-18): the touch reveal must come AFTER the base
	// .codewrap .copy{opacity:0} rule at equal specificity, or the base wins and it stays invisible.
	const baseCopy = css.indexOf(".codewrap .copy { position: absolute");
	const touchCopy = css.indexOf("@media (hover: none) { .codewrap .copy { opacity: .7; } }");
	assert.ok(baseCopy >= 0 && touchCopy > baseCopy, "the touch Copy reveal follows the base opacity:0 rule so it wins the cascade");
	// iOS Safari auto-zooms on focus below 16px; phone inputs inherit body's 15px and
	// #chatpanel select sets .85rem at base (ID specificity needs its own phone rule).
	assert.ok(lastInner.includes("input, select, textarea { font-size: var(--fs-base); }"), "phone inputs/selects/textareas at --fs-base (1rem = 16px, no iOS zoom)");
	assert.ok(lastInner.includes("#chatpanel select, #instrtext, #schedtext, dialog textarea { font-size: var(--fs-base); }"), "ID/dialog textareas and #chatpanel select reach --fs-base despite base font:inherit/.85rem");
	// Header crowding (open lever from Phase 7): fixed buttons alone overflow <450px.
	const top = rule("#top");
	assert.ok(top && /flex-wrap:\s*wrap/.test(top.body), "#top wraps on phone instead of clipping its last buttons");
	// Focus-exit is the only way out of focus mode on touch; at rest it was dimmed to .55.
	const focusexit = lastRules.find((r) => r.selector.trim() === "#focusexit");
	assert.ok(focusexit && /opacity:\s*1/.test(focusexit.body), "#focusexit full opacity on phone");
	// Login page (inline styles, no app.css): token field + submit are primary phone targets.
	assert.ok([...loginHtml.matchAll(/min-height:\s*44px/g)].length >= 2, "login input and button carry min-height: 44px");
});
