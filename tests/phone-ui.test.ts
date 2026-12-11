// Phone chrome (GUI Phase 7, Card 7A): 44px touch targets, a touch-visible
// chat-delete, the hidden settings-nav headings / splitter, and safe-area
// insets at <=760px only. Static pins on public/app.css + public/index.html;
// desktop rules outside the 760px blocks are untouched by this card.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../public/app.css", import.meta.url), "utf8");
const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");

// Inner text of the @media block whose opening is at `start` (brace-counted,
// so later rules in the file cannot leak into the slice).
function mediaBlockInner(start: number): string {
	const open = css.indexOf("{", start);
	assert.ok(open > start, "760px block opens");
	let depth = 0;
	for (let i = open; i < css.length; i++) {
		if (css[i] === "{") depth++;
		else if (css[i] === "}" && --depth === 0) return css.slice(open + 1, i);
	}
	assert.fail("760px block closes");
}

// Rules of a block inner text as {selector, body} pairs, comments stripped.
function rulesOf(inner: string): { selector: string; body: string }[] {
	const text = inner.replace(/\/\*[\s\S]*?\*\//g, "");
	const rules: { selector: string; body: string }[] = [];
	for (const m of text.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
		rules.push({ selector: m[1].trim(), body: m[2] });
	}
	return rules;
}

const lastStart = css.lastIndexOf("@media (max-width: 760px)");
const lastInner = mediaBlockInner(lastStart);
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
		"#chats button.folder-pin",
		"#chats button.folder-gear",
		"#sidefoot #globalbtn",
		"#f button",
		".chips .chip",
		"#dock button",
		".settings-nav button:not(.linkish)",
		".chatpanel-tabs button",
		"#chatpanelclose",
		"#chatpanel .opt",
		".run-summary",
		"details.tool > summary",
		"details.event-pill > summary",
	]) {
		assert.ok(tallSelectors.includes(sel), `${sel} has min-height: 44px at <=760px`);
	}
	// Folder pin/gear/plus share .folder-plus in app.js, and the pinned-folder
	// move arrows carry it too — the plus rule must exclude .folder-move.
	assert.ok(
		tallSelectors.includes("#chats button.folder-plus:not(.folder-move)"),
		"folder pin/gear/plus (via .folder-plus) are 44px, with .folder-move excluded",
	);
	// 44px exists only inside the last 760px block: the grouped rule + chat-del.
	assert.equal([...css.matchAll(/min-height:\s*44px/g)].length, 2, "no 44px sizing outside the phone block");
});

test("the recorded exceptions carry no 44px sizing in the last 760px block", () => {
	// Strip :not(...) first: the exclusions name .folder-move/.linkish only to
	// keep them out, so judge what each selector actually targets.
	const targets = tallSelectors.map((s) => s.replace(/:not\([^)]*\)/g, "")).join("\n");
	for (const exception of [".folder-move", ".entry-actions", ".codewrap", ".linkish", ".rail-chat", "#railnew", "#railbtn"]) {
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
	const settingsInner = mediaBlockInner(css.indexOf("@media (max-width: 760px)"));
	assert.ok(settingsInner.includes(".settings-nav-heading { display: none; }"), "headings display: none at <=760px");
	assert.ok(!settingsInner.includes("flex-basis: 100%"), "the old flex-basis: 100% pin is gone");
	assert.ok(css.includes("env(safe-area-inset-"), "env(safe-area-inset- is used");
	assert.ok(lastInner.includes("padding: env(safe-area-inset-top)"), "#top top padding takes the top inset");
	assert.ok(lastInner.includes("margin-bottom: calc(.7rem + env(safe-area-inset-bottom))"), "#actions bottom margin takes the bottom inset");
});
