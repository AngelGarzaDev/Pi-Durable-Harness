import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// ALIGN-FIX: every transcript row that carries a .kind-icon is a two-column grid row —
// icon in column 1, exactly one .kind-body in column 2 — committed entries, the live
// block (item 1) and the Work run wrapper (item 2) alike; short chats stack at the top
// of #transcript instead of stretching (item 3). Source-string pins, like the other
// UI suites: the shapes are the contract, and one shared helper keeps them identical.

const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
const css = readFileSync(new URL("../public/app.css", import.meta.url), "utf8");

test("ALIGN-FIX item 1: one shared helper builds icon + kind-body for committed and live rows", () => {
	assert.match(app, /function kindIconSpan\(iconName\) \{/, "kindIconSpan helper exists");
	assert.match(app, /function kindBodyWrap\(\.\.\.children\) \{/, "kindBodyWrap helper exists");
	assert.match(app, /function appendKindIconBody\(row, iconName, \.\.\.bodyChildren\) \{/, "appendKindIconBody helper exists");
	const kindBodyAssignments = app.split('wrap.className = "kind-body"').length - 1;
	assert.equal(kindBodyAssignments, 1, "the .kind-body class is assigned in exactly one place (kindBodyWrap)");
	assert.ok(app.includes('appendKindIconBody(div, "thinking", det);'), "live thinking uses the shared helper");
	assert.ok(app.includes('appendKindIconBody(div, "note", role, body);'), "live reply text uses the shared helper");
	assert.ok(app.includes("appendKindIconBody(div, it.kind, role, body);"), "committed assistant rows use the shared helper");
	assert.ok(app.includes("appendKindIconBody(div, it.kind, det);"), "committed thinking rows use the shared helper");
	assert.ok(app.includes("appendKindIconBody(div, it.kind, topRow);"), "subagent report rows use the shared helper");
	assert.ok(app.includes("appendKindIconBody(div, it.kind, msgLabel, msgText);"), "user rows pass label+text straight to the shared helper (no nested kind-body)");
	assert.ok(app.includes("appendKindIconBody(div, it.kind, holder);"), "other rows pass a plain holder to the shared helper (no nested kind-body)");
	assert.ok(!app.includes("const bodyWrap = kindBodyWrap()"), "no pre-wrapped bodyWrap is nested inside the helper's kind-body");
	assert.ok(!app.includes("div.append(kindSpan, role, body)"), "live text no longer appends role/body unwrapped (the squeeze bug)");
	assert.ok(!app.includes("div.append(kindSpan, det)"), "live thinking no longer appends details unwrapped");
	assert.ok(!app.includes("div.append(kindSpan, bodyWrap)"), "no manual kindSpan+bodyWrap appends remain");
});

test("ALIGN-FIX item 2: the Work run sits in column 2 on the same grid as message bodies", () => {
	assert.ok(app.includes('row.className = "entry run-row kind-work" + (summary.errors > 0 ? " run-has-error" : "")'), "renderRun returns an entry run-row wrapper carrying kind-work and, on errors, run-has-error");
	assert.ok(app.includes('appendKindIconBody(row, "work", run);'), "the run card itself is the kind-body child");
	assert.ok(!app.includes('"kind-icon run-icon"'), "the work icon left the run summary (it lives in the gutter now)");
	assert.match(
		css,
		/\.entry > \.kind-note, [^{]*\.entry\.run-row[^{]*\{ display: grid; grid-template-columns: 36px minmax\(0, 1fr\); gap: 12px; align-items: start; \}/,
		"run rows share the exact two-column grid template with note bodies, so the card's left edge equals a note .kind-body's left edge",
	);
	assert.ok(css.includes(".run.kind-work { border: 1px solid"), "the run card keeps its frame");
	assert.ok(css.includes("border-left: 3px solid var(--k-work);"), "the run card keeps its amber left bar");
	assert.ok(css.includes("background: var(--k-work-tint);"), "the run card keeps its tint");
	assert.ok(!css.includes(".run-summary .kind-icon"), "the old inline-summary icon rule is gone");
	assert.ok(app.includes('if (summary.errors > 0) run.classList.add("run-has-error");'), "the inner run carries run-has-error co-located with kind-work, so Problems mode (selecting .kind-work:not(.run-has-error)) keeps failed runs visible while conversation mode hides all .kind-work runs including failed ones (CONV-HIDE-FAILED, owner decision 2026-12-23)");
	assert.ok(css.includes(".run-row { margin-top: .6rem; }"), "the run row carries the top margin");
	assert.ok(css.includes(".run-row .run { margin-top: 0; }"), "the card inside the row drops its top margin so it aligns with the gutter icon");
});

test("ALIGN-FIX item 3: a short chat stacks rows at the top instead of stretching them", () => {
	assert.ok(
		css.includes("display: flex; flex-direction: column; scroll-behavior: smooth;"),
		"#transcript is column flex (SCROLL-UP-FIX reverted row/wrap): main-axis overflow, short chats stack at the top without stretching",
	);
	assert.ok(css.includes("#transcript:empty::before"), "the empty state is still styled");
	assert.ok(!css.includes("#transcript:empty { align-content: stretch; }"), "the row/wrap-era empty stretch rule is gone (column flex centres the ::before via auto margins)");
	assert.ok(!/#transcript \{[^}]*flex-direction: row/.test(css), "the fragile row/wrap transcript axis stays reverted (#transcript is column flex)");
	assert.ok(css.includes("#transcript > .entry-pill { width: auto; max-width: none; flex: 0 1 auto; align-self: center; }"), "pills centre via align-self under column flex");
	assert.ok(css.includes('content: "What are we working on?"; margin: auto;'), "the empty state still centres itself");
});

test("ALIGN-FIX: the stale LIVE-STREAM gutter comment is gone", () => {
	assert.ok(!css.includes("Gutter padding comes from"), "no comment claims gutter padding the grid no longer provides that way");
	assert.ok(css.includes("kindBodyWrap row shape (ALIGN-FIX)"), "the live-entry comment describes the shared row shape");
});

test("ICON-ALIGN: each gutter icon drops to its box headline line, not the box top", () => {
	assert.ok(css.includes(".kind-answer > .kind-icon, .fold-row > .kind-icon { padding-top: .55rem; }"), "answer and fold icons offset by their .55rem box padding");
	assert.ok(css.includes(".kind-question > .kind-icon { padding-top: .55rem; }"), "question icon offsets by its .55rem box padding (ASK-BOX-THEME)");
	assert.ok(css.includes(".entry > .kind-question .kind-body { background: var(--question-bg); border: 1px solid var(--question-border); border-radius: var(--radius-lg); padding: .55rem .8rem; }"), "question body padding the .55rem offset derives from (ASK-BOX-THEME)");
	assert.ok(css.includes(".kind-steer > .kind-icon { padding-top: .6rem; }"), "steer icon offsets by its .6rem box padding");
	assert.ok(css.includes(".run-row > .kind-icon, .kind-subagent:has(.subagent-report-row) > .kind-icon { padding-top: .75rem; }"), "wrench and subagent-report icons offset by card .55rem + summary .2rem");
	assert.ok(css.includes(".kind-thinking > .kind-icon { padding-top: .2rem; }"), "thinking icon offsets by its summary padding");
	assert.ok(css.includes(".run { margin-top: .6rem; padding: .55rem .8rem .55rem .7rem; }"), "run card top padding the .75rem offset derives from");
	assert.ok(css.includes(".run-summary { display: flex; align-items: baseline; gap: .4rem; padding: .2rem .5rem;"), "run summary padding the .75rem offset derives from");
	assert.ok(css.includes(".entry > .kind-answer .kind-body { background: var(--surface); border: 1px solid color-mix(in srgb, var(--k-answer) 32%, transparent); border-radius: var(--radius-lg); padding: .55rem .8rem; }"), "answer body padding the .55rem offset derives from");
	assert.ok(css.includes(".entry > .kind-steer .kind-body { background: transparent; border: 1px solid var(--k-you); border-radius: var(--radius-lg); padding: .6rem .95rem; color: var(--user-text); }"), "steer body padding the .6rem offset derives from");
	assert.ok(css.includes(".fold-band { border: 1px dashed var(--k-fold); background: var(--k-fold-tint); color: var(--k-fold); border-radius: var(--r-card); padding: .55rem .8rem;"), "fold band padding the .55rem offset derives from");
	assert.ok(css.includes(".thinking-row > summary { font-family: var(--mono); font-size: var(--fs-xs); letter-spacing: .04em; color: var(--k-thinking); cursor: pointer; padding: .2rem 0; }"), "thinking summary padding the .2rem offset derives from");
	assert.ok(css.includes(".subagent-report-row { border: 1px solid color-mix(in srgb, var(--k-subagent) 35%, transparent); background: var(--k-subagent-tint); border-radius: var(--radius); padding: .55rem .8rem; }"), "subagent report padding the .75rem offset derives from");
	assert.ok(!css.includes(".kind-you > .kind-icon { padding-top"), "the you/spoken 36px chip already centres on its label line — no offset");
	assert.ok(!css.includes(".kind-spoken > .kind-icon { padding-top"), "the spoken chip already centres on its label line — no offset");
	assert.ok(!css.includes(".kind-note > .kind-icon { padding-top"), "the unboxed note headline already aligns with its icon — no offset");
});
