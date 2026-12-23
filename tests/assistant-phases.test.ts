import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const js = readFileSync(join(root, "public/app.js"), "utf8");
const css = readFileSync(join(root, "public/app.css"), "utf8");

test("items() tags assistant text with interim/final phase", () => {
	assert.ok(js.includes('const hasToolCall = blocks.some((b) => b.type === "toolCall");'));
	assert.ok(js.includes('const phase = hasToolCall || msg.stopReason === "toolUse" ? "interim" : "final"'));
});

test("render() applies the phase class and the Note/Answer role labels", () => {
	assert.ok(js.includes('div.className = it.cls + (it.phase ? ` ${it.phase}` : "") + ` ${kindClass(it.kind)}`;'));
	assert.ok(js.includes('role.textContent = it.phase === "interim" ? "Note" : "Answer";'));
});

test("CSS quiets interim text and separates a final reply after tool steps", () => {
	assert.ok(css.includes(".entry > .assistant.interim { color: var(--text-dim); }"));
	assert.ok(css.includes(".kind-note .role { display: inline-block;"), "NOTE label sits inline at the note text start");
	// ALIGN-FIX flip: renderRun returns the .run-row wrapper, so the separator
	// selector targets the wrapper sibling (the old .run selector went dead).
	assert.ok(css.includes(".run-row + .entry .assistant.final:first-of-type { border-top: 1px solid var(--line); margin-top: 1rem; padding-top: .8rem; }"));
	assert.ok(!css.includes(".run + .entry"), "no dead .run sibling selector remains (ALIGN-FIX)");
});

test("the run is a framed card, not a left rail", () => {
	assert.ok(css.includes(".run { margin-top: .6rem; padding: .55rem .8rem .55rem .7rem; }"), "runs are framed cards, not rails");
	assert.ok(css.includes(".run-steps { display: flex; flex-direction: column; gap: .45rem; margin: .35rem 0 .5rem .45rem; padding-left: .9rem; border-left: 0; }"));
});

test("final replies keep the hidden role label (base rule retained)", () => {
	assert.ok(css.includes(".assistant .role { display: none; }"));
});

test("WA-3: answers are raised cards with a visible Answer label; thinking rows are styled", () => {
	assert.ok(css.includes(".entry > .kind-answer .kind-body { background: var(--surface);"), "final answers sit on a raised card");
	assert.ok(css.includes(".kind-answer .role { display: block;"), "the Answer label overrides the hidden base role on cards");
	assert.ok(css.includes(".kind-answer .md { color: var(--text); }"), "answer text is full contrast");
	assert.ok(css.includes(".kind-note { font-size: var(--fs-sm);"), "notes are compact");
	assert.ok(css.includes(".thinking-row > summary {"), "thinking summary line is styled");
});
