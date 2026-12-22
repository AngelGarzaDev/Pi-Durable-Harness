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
	assert.ok(css.includes(".entry > .assistant.interim { border-left: 2px solid var(--line); padding-left: .8rem; color: var(--text-dim); }"));
	assert.ok(css.includes(".assistant.interim:first-of-type .role { display: block; margin-bottom: .15rem; color: var(--muted); font-size: var(--fs-xs); letter-spacing: .06em; text-transform: uppercase; }"));
	assert.ok(css.includes(".run + .entry .assistant.final:first-of-type { border-top: 1px solid var(--line); margin-top: 1rem; padding-top: .8rem; }"));
});

test("the run summary and steps share the interim left rail", () => {
	assert.ok(css.includes(".run { margin-top: .6rem; border-left: 2px solid var(--line); padding-left: .8rem; }"));
	assert.ok(css.includes(".run-steps { display: flex; flex-direction: column; gap: .45rem; margin: .35rem 0 .5rem .45rem; padding-left: .9rem; border-left: 0; }"));
});

test("final replies keep the hidden role label (base rule retained)", () => {
	assert.ok(css.includes(".assistant .role { display: none; }"));
});

test("WA-3: answers are raised cards with a visible Answer label; thinking rows are styled", () => {
	assert.ok(css.includes(".entry > .kind-answer { background: var(--surface);"), "final answers sit on a raised card");
	assert.ok(css.includes(".kind-answer .role { display: block;"), "the Answer label overrides the hidden base role on cards");
	assert.ok(css.includes(".kind-answer .md { color: var(--text); }"), "answer text is full contrast");
	assert.ok(css.includes(".kind-note { font-size: var(--fs-sm);"), "notes are compact");
	assert.ok(css.includes(".thinking-row > summary {"), "thinking summary line is styled");
});
