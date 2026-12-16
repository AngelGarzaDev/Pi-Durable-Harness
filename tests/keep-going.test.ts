import { test } from "node:test";
import assert from "node:assert/strict";
import {
	DEFAULT_MAX_CONTINUES,
	HARD_MAX_CONTINUES,
	KEEP_GOING_MARK,
	KEEP_GOING_PROMPT,
	KEEP_GOING_TEXT,
	clampMaxContinues,
	countContinues,
	decideKeepGoing,
	endsWithDone,
} from "../src/agent/keep-going.ts";

test("DONE must be the last non-empty line, alone as a word", () => {
	assert.equal(endsWithDone("All steps finished.\nDONE"), true);
	assert.equal(endsWithDone("Result: 4\n  DONE  \n\n"), true);
	assert.equal(endsWithDone("DONE\nMore work follows"), false);
	assert.equal(endsWithDone("I am DONE with this."), false);
	assert.equal(endsWithDone(""), false);
});

test("DONE detection tolerates markdown, case and a trailing full stop", () => {
	// Models dress the marker up; a finished task must not be prodded just for that.
	assert.equal(endsWithDone("done"), true);
	assert.equal(endsWithDone("Done"), true);
	assert.equal(endsWithDone("**DONE**"), true);
	assert.equal(endsWithDone("`DONE`"), true);
	assert.equal(endsWithDone("DONE."), true);
	assert.equal(endsWithDone("All finished\n**Done.**"), true);
	assert.equal(endsWithDone("DONE working on it"), false);
	assert.equal(endsWithDone("Task DONE"), false);
});

test("a finished answer stops the loop", () => {
	assert.deepEqual(decideKeepGoing({ answer: "Built it.\nDONE", continuesSoFar: 0, maxContinues: 5 }), { stop: "done" });
});

test("an unfinished answer continues with the marked text", () => {
	const d = decideKeepGoing({ answer: "Step 1 of 3 is done.", continuesSoFar: 0, maxContinues: 5 });
	assert.deepEqual(d, { continue: KEEP_GOING_TEXT });
	assert.ok(KEEP_GOING_TEXT.startsWith(KEEP_GOING_MARK));
	assert.match(KEEP_GOING_TEXT, /DONE/);
});

test("the continue cap stops the loop", () => {
	assert.deepEqual(decideKeepGoing({ answer: "still going", continuesSoFar: 4, maxContinues: 5 }), { continue: KEEP_GOING_TEXT });
	assert.deepEqual(decideKeepGoing({ answer: "still going", continuesSoFar: 5, maxContinues: 5 }), { stop: "cap" });
});

test("an empty answer stops instead of continuing", () => {
	assert.deepEqual(decideKeepGoing({ answer: "   ", continuesSoFar: 0, maxContinues: 5 }), { stop: "empty" });
});

test("a DONE answer wins even at the cap", () => {
	assert.deepEqual(decideKeepGoing({ answer: "x\nDONE", continuesSoFar: 5, maxContinues: 5 }), { stop: "done" });
});

test("max continues is clamped to 1..20 with default 1", () => {
	assert.equal(DEFAULT_MAX_CONTINUES, 1);
	assert.equal(clampMaxContinues(undefined), DEFAULT_MAX_CONTINUES);
	assert.equal(clampMaxContinues(NaN), DEFAULT_MAX_CONTINUES);
	assert.equal(clampMaxContinues(0), 1);
	assert.equal(clampMaxContinues(-3), 1);
	assert.equal(clampMaxContinues(7.9), 7);
	assert.equal(clampMaxContinues(500), HARD_MAX_CONTINUES);
});

test("the continuation does not assert the task is unfinished", () => {
	assert.doesNotMatch(KEEP_GOING_TEXT, /not finished yet/);
	assert.match(KEEP_GOING_TEXT, /If the task is complete/);
	assert.match(KEEP_GOING_TEXT, /If it is not complete yet, continue/);
});

test("the prompt tells the model to put DONE alone on the last line", () => {
	assert.match(KEEP_GOING_PROMPT, /last line containing only DONE/);
	assert.match(KEEP_GOING_PROMPT, /nothing after it/);
	assert.match(KEEP_GOING_PROMPT, /do not write DONE/);
});

test("countContinues counts marked messages since the latest real request", () => {
	assert.equal(countContinues(["build it"]), 0);
	assert.equal(countContinues([KEEP_GOING_TEXT, KEEP_GOING_TEXT, "build it"]), 2);
	assert.equal(countContinues([KEEP_GOING_TEXT, "build it", KEEP_GOING_TEXT]), 1);
	assert.equal(countContinues([]), 0);
});
