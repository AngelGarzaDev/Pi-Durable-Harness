import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { classifyTool, diffCounts, formatDuration, formatRunSummary, formatWorkSummary, pairSteps, summarizeRun, tailLines, targetOf } from "../public/views/run-view.js";

test("classifyTool maps tool names to tallies and everything else to other", () => {
	assert.equal(classifyTool("read"), "read");
	assert.equal(classifyTool("write"), "edited");
	assert.equal(classifyTool("edit"), "edited");
	assert.equal(classifyTool("bash"), "command");
	assert.equal(classifyTool("delegate"), "subagent");
	assert.equal(classifyTool("compress"), "other");
	assert.equal(classifyTool(""), "other");
	assert.equal(classifyTool("Read"), "other");
	assert.equal(classifyTool(null), "other");
	assert.equal(classifyTool(undefined), "other");
	assert.equal(classifyTool(42), "other");
});

test("targetOf takes the first string path field, else the command's first line", () => {
	assert.equal(targetOf({ path: "src/server.ts", filePath: "other.ts", command: "npm test" }), "src/server.ts");
	assert.equal(targetOf({ path: 42, filePath: "src/a.ts" }), "src/a.ts");
	assert.equal(targetOf({ filename: "src/c.ts", file: "src/b.ts" }), "src/b.ts");
	assert.equal(targetOf({ file: "src/b.ts" }), "src/b.ts");
	assert.equal(targetOf({ filename: "src/c.ts" }), "src/c.ts");
	assert.equal(targetOf({ command: "npm test -- tests/x.test.ts\nsecond line" }), "npm test -- tests/x.test.ts");
	assert.equal(targetOf({ command: "" }), "");
	assert.equal(targetOf({}), "");
	assert.equal(targetOf(null), "");
	assert.equal(targetOf(undefined), "");
});

test("diffCounts counts an edit by multiset line difference", () => {
	// "b" appears twice before and once after (one removal), "c" once before and twice after (one addition).
	assert.deepEqual(diffCounts("edit", { oldText: "a\nb\nb\nc", newText: "b\nc\nc\nd" }), { added: 2, removed: 2 });
	assert.deepEqual(diffCounts("edit", { oldText: "a\nb\n", newText: "a\nb\nc\n" }), { added: 1, removed: 0 });
	assert.deepEqual(diffCounts("edit", { oldText: "", newText: "x\ny" }), { added: 2, removed: 0 });
	assert.deepEqual(diffCounts("edit", { oldText: "x\nx", newText: "x\nx\nx" }), { added: 1, removed: 0 });
	assert.deepEqual(diffCounts("edit", { old_string: "a\nb", new_string: "a" }), { added: 0, removed: 1 });
});

test("diffCounts sums the edits array the edit tool sends", () => {
	const args = { path: "src/server.ts", edits: [{ oldText: "// routes", newText: "// routes\nif (ok) return;" }, { oldText: "gone", newText: "" }] };
	assert.deepEqual(diffCounts("edit", args), { added: 1, removed: 1 });
});

test("diffCounts counts a write's content lines and rejects other shapes", () => {
	assert.deepEqual(diffCounts("write", { content: "one\ntwo\n" }), { added: 2, removed: 0 });
	assert.deepEqual(diffCounts("write", { content: "one" }), { added: 1, removed: 0 });
	assert.deepEqual(diffCounts("write", { content: "" }), { added: 0, removed: 0 });
	assert.equal(diffCounts("read", { content: "x" }), null);
	assert.equal(diffCounts("bash", { command: "ls" }), null);
	assert.equal(diffCounts("edit", { oldText: "a" }), null);
	assert.equal(diffCounts("edit", { oldText: 1, newText: "b" }), null);
	assert.equal(diffCounts("edit", {}), null);
	assert.equal(diffCounts("write", { content: 42 }), null);
	assert.equal(diffCounts("write", {}), null);
	assert.equal(diffCounts("edit", null), null);
});

test("tailLines keeps the last n lines", () => {
	assert.equal(tailLines("1\n2\n3\n4\n5\n6\n7"), "3\n4\n5\n6\n7");
	assert.equal(tailLines("1\n2\n3\n4\n5\n6\n7", 2), "6\n7");
	assert.equal(tailLines("a\nb", 5), "a\nb");
	assert.equal(tailLines("a\nb\n", 1), "b");
	assert.equal(tailLines("a\n\nb", 2), "\nb");
	assert.equal(tailLines("a\nb", 0), "");
	assert.equal(tailLines(""), "");
	assert.equal(tailLines(null), "");
	assert.equal(tailLines(undefined), "");
	assert.equal(tailLines(42), "");
});

test("pairSteps pairs results with calls oldest first and ignores other rows", () => {
	const callRead = { cls: "tool-call", tool: "read" };
	const callBash = { cls: "tool-call", tool: "bash" };
	// The first result names bash, but FIFO still pairs it with the oldest waiting call (read).
	const firstResult = { cls: "tool-result", tool: "bash" };
	const errorResult = { cls: "tool-error", tool: "bash" };
	const steps = pairSteps([{ cls: "user", text: "hi" }, callRead, { cls: "assistant", text: "working" }, callBash, firstResult, errorResult]);
	assert.equal(steps.length, 2);
	assert.equal(steps[0].call, callRead);
	assert.equal(steps[0].result, firstResult);
	assert.equal(steps[0].ok, true);
	assert.equal(steps[0].tool, "read");
	assert.equal(steps[1].call, callBash);
	assert.equal(steps[1].result, errorResult);
	assert.equal(steps[1].ok, false);
	assert.equal(steps[1].tool, "bash");
});

test("pairSteps marks errors, keeps unpaired calls and orphan results, and falls back for tool", () => {
	const failed = pairSteps([{ cls: "tool-call", tool: "bash" }, { cls: "tool-result", tool: "bash", ok: false }]);
	assert.equal(failed[0].ok, false);
	const errorCls = pairSteps([{ cls: "tool-call", tool: "bash" }, { cls: "tool-error", tool: "bash", ok: true }]);
	assert.equal(errorCls[0].ok, false);

	const orphan = { cls: "tool-result", tool: "read" };
	const orphanError = { cls: "tool-error", tool: "bash" };
	const lone = { cls: "tool-call", tool: "edit" };
	const steps = pairSteps([orphan, orphanError, lone]);
	assert.deepEqual(steps[0], { call: null, result: orphan, ok: true, tool: "read" });
	assert.deepEqual(steps[1], { call: null, result: orphanError, ok: false, tool: "bash" });
	assert.deepEqual(steps[2], { call: lone, result: null, ok: true, tool: "edit" });

	const fallback = pairSteps([{ cls: "tool-call" }, { cls: "tool-result", tool: "read" }]);
	assert.equal(fallback[0].tool, "read");
	const noTool = pairSteps([{ cls: "tool-call" }, { cls: "tool-result" }]);
	assert.equal(noTool[0].tool, "");
	assert.deepEqual(pairSteps([]), []);
	assert.deepEqual(pairSteps(null), []);
});

test("summarizeRun tallies steps and dedupes duration by msgKey", () => {
	const steps = [
		{ call: { tool: "read", msgKey: "e1:0", durationMs: 1000 }, result: {}, ok: true, tool: "read" },
		{ call: { tool: "read", msgKey: "e1:0", durationMs: 1000 }, result: {}, ok: true, tool: "read" },
		{ call: { tool: "edit", msgKey: "e2:0", durationMs: 2000 }, result: {}, ok: true, tool: "edit" },
		{ call: { tool: "write", msgKey: "e3:0", durationMs: 0 }, result: {}, ok: true, tool: "write" },
		{ call: { tool: "bash", msgKey: "e4:0", durationMs: Number.NaN }, result: {}, ok: false, tool: "bash" },
		{ call: { tool: "delegate", durationMs: 500 }, result: {}, ok: true, tool: "delegate" },
		{ call: { tool: "delegate", durationMs: 250 }, result: {}, ok: true, tool: "delegate" },
		{ call: null, result: {}, ok: false, tool: "mystery" },
		{ call: { tool: "read", msgKey: "e5:0", durationMs: -5 }, result: {}, ok: true, tool: "read" },
	];
	assert.deepEqual(summarizeRun(steps), {
		steps: 9,
		errors: 2,
		tallies: { read: 3, edited: 2, command: 1, subagent: 2, other: 1 },
		durationMs: 3750,
	});
	assert.deepEqual(summarizeRun([]), { steps: 0, errors: 0, tallies: { read: 0, edited: 0, command: 0, subagent: 0, other: 0 }, durationMs: 0 });

	const paired = pairSteps([
		{ cls: "tool-call", tool: "read", msgKey: "e1:0", durationMs: 1200 },
		{ cls: "tool-result", tool: "read", ok: true },
	]);
	assert.deepEqual(summarizeRun(paired), { steps: 1, errors: 0, tallies: { read: 1, edited: 0, command: 0, subagent: 0, other: 0 }, durationMs: 1200 });
});

test("formatDuration rounds to seconds and drops seconds past an hour", () => {
	assert.equal(formatDuration(0), "0s");
	assert.equal(formatDuration(45000), "45s");
	assert.equal(formatDuration(44999), "45s");
	assert.equal(formatDuration(59500), "1m 0s");
	assert.equal(formatDuration(60000), "1m 0s");
	assert.equal(formatDuration(72000), "1m 12s");
	assert.equal(formatDuration(3599000), "59m 59s");
	assert.equal(formatDuration(3600000), "1h 0m");
	assert.equal(formatDuration(3660000), "1h 1m");
	assert.equal(formatDuration(7325000), "2h 2m");
	assert.equal(formatDuration(-1000), "0s");
});

test("formatRunSummary joins duration, steps and nonzero tallies", () => {
	assert.equal(
		formatRunSummary({ steps: 7, errors: 0, durationMs: 72000, tallies: { read: 3, edited: 1, command: 2, subagent: 0, other: 0 } }),
		"Worked for 1m 12s · 7 steps · read 3 files, edited 1, ran 2 commands",
	);
	assert.equal(
		formatRunSummary({ steps: 7, errors: 0, durationMs: 0, tallies: { read: 3, edited: 1, command: 2, subagent: 0, other: 0 } }),
		"7 steps · read 3 files, edited 1, ran 2 commands",
	);
	assert.equal(
		formatRunSummary({ steps: 1, errors: 0, durationMs: 45000, tallies: { read: 1, edited: 1, command: 1, subagent: 1, other: 1 } }),
		"Worked for 45s · 1 step · read 1 file, edited 1, ran 1 command, ran 1 subagent, 1 other tool",
	);
	assert.equal(
		formatRunSummary({ steps: 2, errors: 0, durationMs: 0, tallies: { read: 0, edited: 0, command: 0, subagent: 2, other: 3 } }),
		"2 steps · ran 2 subagents, 3 other tools",
	);
	assert.equal(formatRunSummary({ steps: 3, errors: 0, durationMs: 0, tallies: { read: 0, edited: 0, command: 0, subagent: 0, other: 0 } }), "3 steps");
	assert.equal(formatRunSummary({ steps: 0, errors: 0, durationMs: 72000, tallies: { read: 3, edited: 1, command: 2, subagent: 0, other: 0 } }), "");
});

test("formatWorkSummary splits the Work line from the duration (WA-4)", () => {
	assert.deepEqual(
		formatWorkSummary({ steps: 9, errors: 0, durationMs: 72000, tallies: { read: 4, edited: 2, command: 2, subagent: 1, other: 0 } }),
		{ label: "Work · 9 steps · read 4 · edited 2 · commands 2 · subagent 1", duration: "1m 12s" },
	);
	assert.deepEqual(
		formatWorkSummary({ steps: 1, errors: 1, durationMs: 45000, tallies: { read: 0, edited: 0, command: 0, subagent: 1, other: 1 } }),
		{ label: "Work · 1 step · subagent 1 · other 1", duration: "45s" },
	);
	assert.deepEqual(
		formatWorkSummary({ steps: 2, errors: 0, durationMs: 0, tallies: { read: 0, edited: 0, command: 0, subagent: 0, other: 0 } }),
		{ label: "Work · 2 steps", duration: "" },
	);
	assert.deepEqual(formatWorkSummary({ steps: 0, errors: 0, durationMs: 72000, tallies: {} }), { label: "", duration: "" });
	assert.deepEqual(formatWorkSummary(null), { label: "", duration: "" });
});

test("WA-4 statics: run head uses the Work line, red failed span and subagent role badge", () => {
	const root = join(import.meta.dirname, "..");
	const app = readFileSync(join(root, "public", "app.js"), "utf8");
	assert.ok(app.includes('run.className = "run kind-work"'), "runs are amber Work blocks");
	assert.ok(app.includes("formatWorkSummary(summary)"), "the head uses the WA-4 format");
	assert.ok(app.includes('failed.className = "run-failed"'), "collapsed failures get their own red span");
	assert.ok(app.includes('roleBadge.className = "tool-role-badge"'), "subagent rows carry the role badge");
	const css = readFileSync(join(root, "public", "app.css"), "utf8");
	assert.ok(css.includes(".run-failed { color: var(--k-error);"), "the failed count is red even collapsed");
	assert.ok(css.includes(".tool-role-badge {"), "the role badge is styled");
	assert.ok(css.includes(".run.kind-work { border: 1px solid color-mix(in srgb, var(--k-work) 28%, transparent); border-left: 3px solid var(--k-work);"), "the Work block bar is amber");
});

test("WA-FIX statics + ALIGN-FIX flip: the run icon sits in the gutter of the work row", () => {
	const root = join(import.meta.dirname, "..");
	const app = readFileSync(join(root, "public", "app.js"), "utf8");
	assert.ok(app.includes('icon.className = "kind-icon run-icon"'), "renderRun builds a kind-icon span for the work icon");
	assert.ok(app.includes('icon.innerHTML = kindIcon("work")'), "the run icon is the Work icon");
	// ALIGN-FIX flip (same-strength): the icon moved out of the summary into the
	// gutter column of a wrapper grid row, so the Work card starts in column 2
	// like every .kind-body instead of 48px to its left.
	assert.ok(app.includes("row.append(icon, run)"), "the icon and the run card are the two children of the work row");
	assert.ok(!app.includes("head.appendChild(icon)"), "the icon is no longer inline in the run summary");
	assert.ok(app.includes('row.className = "run-row kind-work"'), "the wrapper row carries kind-work for Show-mode hiding");
	const css = readFileSync(join(root, "public", "app.css"), "utf8");
	assert.ok(css.includes(".run-row { display: grid; grid-template-columns: 36px minmax(0, 1fr); gap: 12px;"), "the work row uses the same gutter grid as the kind rows");
	assert.ok(!css.includes(".run-summary .kind-icon"), "no inline-summary icon rule remains (ALIGN-FIX)");
	assert.ok(css.includes(".run.kind-work { border: 1px solid color-mix(in srgb, var(--k-work) 28%, transparent); border-left: 3px solid var(--k-work);"), "the amber left rule stays");
});
