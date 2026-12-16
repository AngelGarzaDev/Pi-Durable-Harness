// Pure decisions for the turn-limit progress check (src/agent/turn-limit.ts): deterministic stuck evidence,
// judge verdict parsing (fail-closed), continuation text, and the shared continue budget counting.
import { test } from "node:test";
import assert from "node:assert/strict";
import { assessEvidence, buildJudgePrompt, continuationText, latestTurnLimitCheck, parseJudgeVerdict, TURN_LIMIT_CHECK_KIND } from "../src/agent/turn-limit.ts";
import { countContinues, KEEP_GOING_TEXT, TURN_LIMIT_MARK } from "../src/agent/keep-going.ts";

const call = (name: string, args: unknown): any => ({ role: "assistant", content: [{ type: "toolCall", id: "c1", name, arguments: args }] });
const result = (ok: boolean, text = "ok"): any => ({ role: "toolResult", toolCallId: "c1", toolName: "bash", content: [{ type: "text", text }], isError: !ok, timestamp: 0 });

test("assessEvidence: the same tool call three times is stuck, twice is not", () => {
	const same = [call("bash", { command: "make" }), result(true), call("bash", { command: "make" }), result(true)];
	assert.equal(assessEvidence(same).stuck, false);
	const thrice = assessEvidence([...same, call("bash", { command: "make" }), result(true)]);
	assert.equal(thrice.stuck, true);
	assert.match(thrice.reason!, /bash.*3 times/);
	assert.equal(thrice.toolCalls, 3);
});

test("assessEvidence: argument key order does not disguise a repeated call", () => {
	const messages = [call("bash", { a: 1, b: 2 }), call("bash", { b: 2, a: 1 }), call("bash", { a: 1, b: 2 })];
	assert.equal(assessEvidence(messages).stuck, true);
});

test("assessEvidence: five trailing tool failures are stuck, four are not, a success resets the streak", () => {
	const err = () => result(false, "boom");
	assert.equal(assessEvidence([err(), err(), err(), err()]).stuck, false);
	const five = assessEvidence([err(), err(), err(), err(), err()]);
	assert.equal(five.stuck, true);
	assert.match(five.reason!, /all failed/);
	assert.equal(assessEvidence([err(), err(), result(true), err(), err(), err(), err(), err()]).stuck, true);
	assert.equal(assessEvidence([err(), err(), err(), err(), err(), result(true)]).stuck, false);
});

test("parseJudgeVerdict: first-word verdicts with notes", () => {
	assert.deepEqual(parseJudgeVerdict("PROGRESSING\nHalf done; next the schema."), { verdict: "progressing", notes: "Half done; next the schema." });
	assert.equal(parseJudgeVerdict("PROGRESSING: keep going with the migration.").notes, "keep going with the migration.");
	assert.equal(parseJudgeVerdict("progressing\nnotes").verdict, "progressing");
	assert.equal(parseJudgeVerdict("STUCK\nSame failing test three times.").verdict, "stuck");
	assert.match(parseJudgeVerdict("STUCK\nSame failing test three times.").notes, /third|three/);
	assert.equal(parseJudgeVerdict("FINISH").verdict, "finish");
	assert.equal(parseJudgeVerdict("FINISHED\nAll files written.").verdict, "finish");
	assert.match(parseJudgeVerdict("STUCK").notes, /stuck/);
});

test("parseJudgeVerdict: garbled or empty replies fail closed (stuck)", () => {
	assert.equal(parseJudgeVerdict("Sure, that looks fine, carry on.").verdict, "stuck");
	assert.match(parseJudgeVerdict("Sure, that looks fine, carry on.").notes, /not understood/);
	assert.equal(parseJudgeVerdict("").verdict, "stuck");
	assert.equal(parseJudgeVerdict("   \n  ").verdict, "stuck");
});

test("continuationText carries the mark and the judge notes", () => {
	const progressing = continuationText("progressing", "Avoid rerunning the full suite.");
	assert.ok(progressing.startsWith(TURN_LIMIT_MARK));
	assert.match(progressing, /Avoid rerunning the full suite/);
	const finish = continuationText("finish", "");
	assert.ok(finish.startsWith(TURN_LIMIT_MARK));
	assert.match(finish, /DONE/);
});

test("countContinues counts turn-limit resumes against the same budget as keep-going", () => {
	assert.equal(countContinues([`${TURN_LIMIT_MARK} resume`, KEEP_GOING_TEXT, "real request"]), 2);
	assert.equal(countContinues([KEEP_GOING_TEXT, `${TURN_LIMIT_MARK} resume`, "real request"]), 2);
	assert.equal(countContinues([`${TURN_LIMIT_MARK} resume`]), 1);
	assert.equal(countContinues(["real request", KEEP_GOING_TEXT]), 0);
	assert.equal(countContinues([]), 0);
});

test("latestTurnLimitCheck belongs to the current request only", () => {
	const check = (verdict: string) => ({ kind: TURN_LIMIT_CHECK_KIND, data: { verdict, continues: 1, maxContinues: 2 } });
	const user = (text: string) => ({ kind: "pi.user", model: [{ role: "user", content: text }] });
	assert.equal(latestTurnLimitCheck(undefined), undefined);
	assert.equal(latestTurnLimitCheck([user("hi"), check("progressing")])?.verdict, "progressing");
	assert.equal(latestTurnLimitCheck([check("cap"), user("a new request")]), undefined);
	assert.equal(latestTurnLimitCheck([user("hi"), check("stuck"), user(`${TURN_LIMIT_MARK} resume`), check("progressing")])?.verdict, "progressing");
});

test("buildJudgePrompt names the verdicts, the request, the evidence, and truncates long activity", () => {
	const messages = [call("bash", { command: "x".repeat(500) }), result(true, "y".repeat(500))];
	const prompt = buildJudgePrompt({ request: "Migrate the database", evidence: assessEvidence(messages), messages });
	assert.match(prompt, /PROGRESSING/);
	assert.match(prompt, /STUCK/);
	assert.match(prompt, /FINISH/);
	assert.match(prompt, /Migrate the database/);
	assert.match(prompt, /1 tool calls, 1 results \(0 errors\)/);
	assert.equal(prompt.includes("x".repeat(200)), false);
});
