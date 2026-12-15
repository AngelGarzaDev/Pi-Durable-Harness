// Composer: the chat box is multi-line (Enter sends, Shift+Enter newline) and the
// per-chat settings live in a collapsible panel, not in the row under the box.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
const css = readFileSync(new URL("../public/app.css", import.meta.url), "utf8");
const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");

const section = (open: string, close: string) => {
	const m = html.match(new RegExp(open.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "[\\s\\S]*?" + close.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
	return m ? m[0] : "";
};
const bar = section('<form id="f"', "</form>");
const options = section('<aside id="chatpanel"', "</aside>");
const actions = section('<div id="actions">', "</div>");

test("the chat box is a textarea that still refuses autofill", () => {
	assert.match(html, /<textarea id="msg"[^>]*>/);
	assert.match(html, /<textarea id="msg"[^>]*autocomplete="off"/);
	assert.match(html, /<textarea id="msg"[^>]*data-1p-ignore="true"/);
	assert.match(html, /<textarea id="msg"[^>]*data-bwignore="true"/);
});

test("Enter sends and Shift+Enter starts a new line, respecting IME composition", () => {
	assert.ok(app.includes('e.key === "Enter" && !e.shiftKey && !e.isComposing'), "keydown sends on plain Enter only");
	assert.ok(app.includes("requestSubmit()"), "sending reuses the form submit path");
	// The visible hint under the box was removed at the owner's request (2026-12-14); the Enter
	// behaviour pinned above is unchanged (the Send tooltip still states it).
	assert.ok(!html.includes("Shift+Enter for a new line"), "the hint under the box is gone");
	assert.ok(!html.includes('id="composerhint"'), "no composerhint element remains");
});

test("the box grows with its text", () => {
	assert.ok(app.includes("function growInput()"), "growInput exists");
	assert.ok(app.includes('addEventListener("input", growInput)'), "grows while typing");
});

test("run controls sit in the composer bar", () => {
	for (const id of ["attach", "convo", "steer", "stop", "send"])
		assert.ok(bar.includes(`id="${id}"`), `#${id} is in the bar`);
	assert.match(bar, /<textarea id="msg"/);
});

test("Attach is one button with a Files/Folder menu", () => {
	assert.ok(bar.includes('id="attachmenu"'), "menu exists");
	assert.ok(bar.includes('id="attachfiles"'), "Files item exists");
	assert.ok(bar.includes('id="attachfolder"'), "Folder item exists");
	assert.ok(!bar.includes('id="attachdir"'), "the separate Folder button is gone");
	assert.ok(app.includes('getElementById("attachfiles").onclick'), "Files picks the file input");
	assert.ok(app.includes('getElementById("attachfolder").onclick'), "Folder picks the directory input");
});

test("per-chat settings live in the chat panel, not under the box", () => {
	// Conversation mode replaced the #readaloud checkbox: #convo is a composer-bar toggle now (see above).
	for (const id of ["review", "reviewer", "chatmodel", "thinkingchat", "billioncontext", "keepgoing", "keepmax"])
		assert.ok(options.includes(`id="${id}"`), `#${id} is in the chat panel`);
	assert.ok(!options.includes('id="readaloud"'), "#readaloud is gone from the chat panel (replaced by #convo in the composer bar)");
	assert.ok(bar.includes('id="convo"'), "#convo exists in the composer bar");
	assert.ok(!actions.includes('id="review"'), "review left the actions row");
});

test("the needs-you strips sit in the dock above the composer, with notice and working outside it", () => {
	const dockStart = html.indexOf('<div id="dock"');
	assert.ok(dockStart > 0, "the dock exists");
	const dock = html.slice(dockStart, html.indexOf('<form id="f"'));
	for (const id of ["dockhead", "pushes", "questions", "queued", "subagents"])
		assert.ok(dock.includes(`id="${id}"`), `#${id} is inside the dock`);
	const order = ["dockhead", "pushes", "questions", "queued", "subagents"].map((id) => dock.indexOf(`id="${id}"`));
	assert.deepEqual([...order].sort((a, b) => a - b), order, "dock strips are in dockhead, pushes, questions, queued, subagents order");
	assert.ok(!dock.includes('id="notice"'), "notice stays outside the dock");
	assert.ok(!dock.includes('id="working"'), "the working line stays outside the dock");
	assert.ok(html.indexOf('id="notice"') < dockStart && html.indexOf('id="working"') < dockStart, "notice and working sit above the dock");
});

test("quick chips sit in the composer bar between the text box and its tools", () => {
	for (const [id, label] of [["chip-review", "Review"], ["chip-keepgoing", "Keep going"], ["chip-delegates", "Delegates"]] as const) {
		assert.ok(bar.includes(`id="${id}"`), `#${id} is in the bar`);
		assert.ok(bar.includes(`>${label}</button>`), `#${id} is labelled ${label}`);
		assert.ok(bar.includes(`id="${id}" class="chip" aria-pressed="false"`), `#${id} starts unpressed`);
	}
	const order = ['id="msg"', 'id="chip-review"', 'id="chip-keepgoing"', 'id="chip-delegates"', 'class="bar-tools"'].map((s) => bar.indexOf(s));
	assert.ok(order.every((n) => n >= 0), "text box, chips and tools are all in the bar");
	assert.deepEqual([...order].sort((a, b) => a - b), order, "chips sit after the text box and before the bar tools");
});

test("the Compact and New context buttons are gone, and the token metrics sit at the right", () => {
	for (const id of ["compact", "reset"])
		assert.ok(!actions.includes(`id="${id}"`), `#${id} is no longer in the actions row`);
	assert.ok(!html.includes('id="compact"') && !html.includes('id="reset"'), "neither button exists anywhere");
	assert.ok(!app.includes('getElementById("compact")') && !app.includes('getElementById("reset")'), "no client handlers remain");
	const server = readFileSync(new URL("../src/server.ts", import.meta.url), "utf8");
	assert.ok(!server.includes('type: "compact"') && !server.includes('type: "reset"'), "no server compact/reset messages remain");
	assert.ok(actions.includes('id="chatstats"'), "token metrics are still in the actions row");
	assert.match(css, /#actions #chatstats \{ margin-left: auto; \}/, "token metrics are pushed to the right");
});
