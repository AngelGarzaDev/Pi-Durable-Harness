import { test } from "node:test";
import assert from "node:assert/strict";
import { collapsePlan, expandLabel, COLLAPSE_MAX_LINES, COLLAPSE_MAX_CHARS } from "../public/views/tool-view.js";

test("short text is shown in full", () => {
	const plan = collapsePlan("hello\nworld");
	assert.equal(plan.collapsed, false);
	assert.equal(plan.preview, "hello\nworld");
	assert.equal(plan.lines, 2);
});

test("empty and missing text are not collapsed", () => {
	assert.equal(collapsePlan("").collapsed, false);
	assert.equal(collapsePlan(undefined).collapsed, false);
	assert.equal(collapsePlan(undefined).chars, 0);
});

test("many short lines keep the first maxLines lines", () => {
	const text = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`).join("\n");
	const plan = collapsePlan(text);
	assert.equal(plan.collapsed, true);
	assert.equal(plan.preview.split("\n").length, COLLAPSE_MAX_LINES);
	assert.ok(plan.preview.startsWith("line 1\n"));
	assert.equal(plan.lines, 20);
	assert.equal(plan.chars, text.length);
});

test("one very long line is cut to maxChars", () => {
	const text = "x".repeat(COLLAPSE_MAX_CHARS * 3);
	const plan = collapsePlan(text);
	assert.equal(plan.collapsed, true);
	assert.equal(plan.preview.length, COLLAPSE_MAX_CHARS);
	assert.equal(plan.lines, 1);
	assert.equal(plan.chars, text.length);
});

test("text exactly at the limits is not collapsed", () => {
	const text = Array.from({ length: COLLAPSE_MAX_LINES }, () => "a").join("\n");
	assert.equal(collapsePlan(text).collapsed, text.length > COLLAPSE_MAX_CHARS);
	assert.equal(collapsePlan("y".repeat(COLLAPSE_MAX_CHARS)).collapsed, false);
	assert.equal(collapsePlan("y".repeat(COLLAPSE_MAX_CHARS + 1)).collapsed, true);
});

test("expand label gives the full size", () => {
	assert.equal(expandLabel({ lines: 1, chars: 900 }), "Show all (1 line, 900 chars)");
	assert.equal(expandLabel({ lines: 40, chars: 2000 }), "Show all (40 lines, 2000 chars)");
});
