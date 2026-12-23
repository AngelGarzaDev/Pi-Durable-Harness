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
	stopLabel,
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

test("an answer ending in a question to the user stops awaiting instead of prodding", () => {
	assert.deepEqual(decideKeepGoing({ answer: "What is the bug doing?", continuesSoFar: 0, maxContinues: 5 }), { stop: "awaiting" });
	assert.deepEqual(decideKeepGoing({ answer: "Step done.\nWhat should I do next?", continuesSoFar: 0, maxContinues: 5 }), { stop: "awaiting" });
});

test("an answer asking the user to decide or provide something stops awaiting", () => {
	assert.deepEqual(decideKeepGoing({ answer: "I need your input on the scope before I continue.", continuesSoFar: 0, maxContinues: 5 }), { stop: "awaiting" });
	assert.deepEqual(decideKeepGoing({ answer: "Please tell me which option you prefer.", continuesSoFar: 0, maxContinues: 5 }), { stop: "awaiting" });
});

test("awaiting wins at the cap, but DONE still wins over a question", () => {
	assert.deepEqual(decideKeepGoing({ answer: "What next?", continuesSoFar: 5, maxContinues: 5 }), { stop: "awaiting" });
	assert.deepEqual(decideKeepGoing({ answer: "Ready?\nDONE", continuesSoFar: 0, maxContinues: 5 }), { stop: "done" });
});

test("a mid-answer question whose last line is a progress statement still continues", () => {
	assert.deepEqual(decideKeepGoing({ answer: "Should I use the cache?\nStep 1 done, continuing to step 2.", continuesSoFar: 0, maxContinues: 5 }), { continue: KEEP_GOING_TEXT });
});

test("the awaiting stop has its own label", () => {
	assert.equal(stopLabel("awaiting"), "Stopped: waiting for your reply.");
});

test("markdown- or quote-dressed trailing questions still stop awaiting", () => {
	for (const answer of ["**What is the bug doing?**", "`What is the bug doing?`", "\"What is the bug doing?\"", "(What is the bug doing?)"]) {
		assert.deepEqual(decideKeepGoing({ answer, continuesSoFar: 0, maxContinues: 5 }), { stop: "awaiting" }, answer);
	}
});

test("each awaiting phrase alternative on the last line stops awaiting", () => {
	const phrases = [
		"I need you to confirm the scope.",
		"I need your approval to proceed.",
		"I need your decision on this.",
		"I need your answer before continuing.",
		"I need your reply to unblock this.",
		"Waiting for your go-ahead.",
		"Awaiting your instructions.",
		"Please confirm the scope.",
		"Please choose one of these options.",
		"Please provide the missing file.",
		"Let me know what you decide.",
		"Let me know which option you pick.",
		"Which one should I use?",
		"Which option do you prefer below?",
		"Which way should this go?",
		"Which approach do you want?",
		"Do you want the short version?",
		"Would you like a summary first?",
		"Should I deploy this now?",
	];
	for (const answer of phrases) {
		assert.deepEqual(decideKeepGoing({ answer, continuesSoFar: 0, maxContinues: 5 }), { stop: "awaiting" }, answer);
	}
});

test("accepted false positive: a progress last line carrying a trigger phrase stops awaiting (visible stop note, no prod loop)", () => {
	assert.deepEqual(decideKeepGoing({ answer: "Step 2 done; deciding which one to deploy next.", continuesSoFar: 0, maxContinues: 5 }), { stop: "awaiting" });
});

test("countContinues counts marked messages since the latest real request", () => {
	assert.equal(countContinues(["build it"]), 0);
	assert.equal(countContinues([KEEP_GOING_TEXT, KEEP_GOING_TEXT, "build it"]), 2);
	assert.equal(countContinues([KEEP_GOING_TEXT, "build it", KEEP_GOING_TEXT]), 1);
	assert.equal(countContinues([]), 0);
});
