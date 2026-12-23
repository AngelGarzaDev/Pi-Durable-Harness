// Main area layout (redesign 2026-12): a slim header, the chat panel drawer, one-line tool rows, and a composer
// whose run controls only show while a run is in progress. Static checks on public/index.html and public/app.js.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { toolSummary } from "../public/views/tool-view.js";

const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
const css = readFileSync(new URL("../public/app.css", import.meta.url), "utf8");
const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");

const between = (open: string, close: string) => {
	const start = html.indexOf(open);
	assert.ok(start >= 0, `${open} is in the page`);
	const end = html.indexOf(close, start);
	assert.ok(end > start, `${open} is closed by ${close}`);
	return html.slice(start, end);
};

test("the header holds the chats toggle, crumb, title, show filter, status, model chip, context ring, panel button and Focus, and nothing else that needs a click", () => {
	const top = between('<div id="top">', '<dialog id="globaldlg"');
	for (const id of ["chatsbtn", "crumb", "title", "showfilter", "status", "modelchip", "ctxring", "chatpanelbtn", "focusbtn"]) assert.ok(top.includes(`id="${id}"`), `#${id} is in the header`);
	assert.ok(!top.includes('id="globalbtn"'), "Settings moved to the sidebar footer (Phase 5), so #globalbtn is no longer in the header");
	// Card 7B (PLAN D3): #chatsbtn is the fifth header button but phone-only —
	// display:none above 760px, so desktop header density is unchanged.
	// WA-POLISH item 13: the Show filter segmented group also lives in the header (3 buttons).
	assert.equal([...top.matchAll(/<button /g)].length, 8, "eight buttons: chats toggle (phone-only), three Show filter modes, model chip, context ring, chat panel and Focus");
	assert.match(css, /#top #chatsbtn \{ display: none; \}/, "#chatsbtn is hidden on desktop widths");
});

test("the chat panel holds the per-chat switches and the instructions box", () => {
	const options = between('<aside id="chatpanel"', "</aside>");
	for (const id of ["instrform", "instrtext", "instrmsg"]) assert.ok(options.includes(`id="${id}"`), `#${id} is in the chat panel`);
	assert.ok(!options.includes('id="pushallow"'), "#pushallow left the chat panel (PR4-3: Folder settings only)");
	assert.ok(!html.includes('<details id="instr">'), "the separate Chat instructions panel is gone");
	assert.ok(app.includes("!panelEl.contains(/** @type {Node} */ (e.target))"), "a click outside closes the chat panel (CJ2 flip: e.target Node-casts)");
	assert.ok(app.includes("!panelBtn.contains(/** @type {Node} */ (e.target))"), "the panel button itself is exempt, so its toggle is not undone (CJ2 flip: Node-cast)");
	assert.ok(app.includes("closeChatPanel(false)"), "an outside click closes without stealing focus");
});

test("Sign out is a real button at the bottom of the Settings nav, not text inside the status line", () => {
	// Card 6B (PLAN D7): #logout moved from the dialog head to the bottom of the settings nav.
	const head = between('<div class="settings-head">', '<p class="muted settings-intro">');
	assert.ok(!head.includes('id="logout"'), "Sign out left the Settings header");
	const nav = between('<nav class="settings-nav"', "</nav>");
	assert.ok(nav.includes('id="logout"'), "Sign out sits in the Settings nav");
	assert.ok(nav.indexOf('id="logout"') > nav.indexOf('data-section="about"'), "Sign out follows the last section button");
	assert.equal([...html.matchAll(/id="logout"/g)].length, 1, "id=logout occurs exactly once");
	assert.doesNotMatch(between('<span id="status"', "</span>"), /<button/, "status is text only, so setting its text cannot remove a button");
});

test("the status text is set through setStatus, which also sets the dot colour", () => {
	assert.ok(app.includes("status.dataset.state = statusState(state)"), "setStatus sets data-state");
	assert.equal([...app.matchAll(/status\.textContent\s*=/g)].length, 1, "only setStatus writes the status text");
	assert.match(css, /#status\[data-state="ok"\]::before/);
});

test("Steer and Stop show only while a run is in progress", () => {
	assert.ok(app.includes('document.body.classList.toggle("busy", !!text)'), "the working label drives body.busy");
	assert.match(css, /body:not\(\.busy\) #steer, body:not\(\.busy\) #stop \{ display: none; \}/);
});

test("notice, working line and questions sit between the transcript and the composer, in that order", () => {
	const order = ['id="transcript"', 'id="notice"', 'id="working"', 'id="questions"', '<form id="f"', '<div id="actions">'].map((s) => html.indexOf(s));
	assert.ok(order.every((n) => n > 0), "all parts exist");
	assert.deepEqual([...order].sort((a, b) => a - b), order);
});

test("tool calls and results are one-line rows that open to the full text", () => {
	assert.ok(app.includes("function renderToolRow("), "renderToolRow exists");
	assert.ok(app.includes('row.className = `tool ${it.cls} ${kindClass(it.kind)}`'), "rows keep the tool-call / tool-result / tool-error class");
	assert.match(css, /details\.tool > summary \{/);
});

test("toolSummary gives the first non-empty line, trimmed and cut to the limit", () => {
	assert.equal(toolSummary("\n  first line  \nsecond"), "first line");
	assert.equal(toolSummary(""), "");
	assert.equal(toolSummary(undefined), "");
	assert.equal(toolSummary("abcdef", 3), "abc…");
	assert.equal(toolSummary("abc", 3), "abc");
});

test("messages have a hover action row for Branch from here", () => {
	assert.ok(app.includes('actions.className = "entry-actions"'), "the branch button sits in an actions row");
	assert.match(css, /\.entry:hover \.entry-actions, \.entry-actions:focus-within \{ opacity: 1; \}/);
});

test("ALIGN-FIX: every kind row is icon + one .kind-body, Work card shares the column-2 left edge, short chats stack at the top", () => {
	// Item 1: the shared kindRow helper is the only builder of kind rows in app.js —
	// committed branches and the live block all append [icon, .kind-body] through it.
	assert.match(app, /function kindRow\(kind, \.\.\.children\) \{/, "kindRow helper exists");
	assert.match(app, /bodyWrap\.className = "kind-body";\s*\n\tbodyWrap\.append\(\.\.\.children\)/, "kindRow wraps every child in the single .kind-body");
	assert.equal((app.match(/kindRow\(it\.kind,/g) ?? []).length, 5, "exactly the five committed branches (assistant, thinking, subagent report, user, other) build via kindRow (reviewer LOW: exact count catches a sixth hand-rolled branch)");
	assert.ok(app.includes('kindRow("thinking", det)') && app.includes('kindRow("note", role, body)'), "both live sections build via kindRow");
	assert.doesNotMatch(app, /div\.append\(kindSpan, (?!bodyWrap)/, "no builder appends an unwrapped body beside the icon");
	// Item 2 (structure pin): the Work row grid template is byte-identical to the
	// kind-row grid template, so the card's left edge equals a .kind-body's left edge.
	const kindGrid = "display: grid; grid-template-columns: 36px minmax(0, 1fr); gap: 12px;";
	assert.ok(css.includes(`.entry > .kind-you, .entry > .kind-spoken, .entry > .kind-steer, .entry > .kind-answer, .entry > .kind-note, .entry > .kind-thinking, .entry > .kind-subagent, .entry > .assistant.kind-error { ${kindGrid}`), "kind rows use the 36px gutter grid");
	assert.ok(css.includes(`.run-row { ${kindGrid}`), "the Work row uses the identical gutter grid (same column-2 left edge)");
	assert.ok(css.includes(".kind-body { grid-column: 2;"), "kind bodies are pinned to column 2");
	// Item 3: rows must not stretch over a short chat empty height; they stack
	// at the top. Merge-update: SCROLL-UP-FIX (PR #618) reverted #transcript to
	// column flex — column stacking packs rows at the top with no wrap lines to
	// stretch, and the empty placeholder centres via main-axis margin:auto.
	// The row/wrap align-content pins were adapted to the column mechanism.
	assert.match(css, /#transcript \{[^}]*display: flex; flex-direction: column;/, "#transcript is column flex (rows stack at the top, no wrap stretch)");
	assert.doesNotMatch(css, /#transcript \{[^}]*flex-wrap:/, "no wrap lines remain to stretch over a short chat");
	assert.match(css, /#transcript:empty::before \{[^}]*margin: auto;/, "empty-state ::before centres with margin auto on the column main axis");
});
