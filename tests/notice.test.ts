import { test } from "node:test";
import assert from "node:assert/strict";
import { failureNotice, MODEL_ERROR_KIND, modelErrorEntryData, modelErrorEntryCommand } from "../src/chats/notice.ts";

test("no notice when the newest run has no failure", () => {
	assert.equal(failureNotice(undefined), undefined);
	assert.equal(failureNotice({ "pi.live": {} }), undefined);
	assert.equal(failureNotice({ "pi.agent": { model: {} } }), undefined);
});

test("turn_limit notice names the tool rounds and points at the setting", () => {
	const text = failureNotice({ "pi.live": { runFailure: { reason: "turn_limit", detail: "3 turns" } } });
	assert.match(text!, /^Stopped after 3 turns\./);
	assert.match(text!, /Max tool rounds/);
});

test("turn_limit notice names the keep-going cap when the budget is spent", () => {
	const text = failureNotice({ "pi.live": { runFailure: { reason: "turn_limit", detail: "50 turns" } } }, { verdict: "cap", continues: 1, maxContinues: 1 });
	assert.match(text!, /keep-going limit \(1 extra round\)/);
	assert.match(text!, /was reached/);
});

test("turn_limit notice carries the stuck reason from the progress check", () => {
	const text = failureNotice({ "pi.live": { runFailure: { reason: "turn_limit", detail: "50 turns" } } }, { verdict: "deterministic", reason: "The same tool call (bash) ran 3 times without the approach changing." });
	assert.match(text!, /ran 3 times/);
	assert.match(text!, /Send a message to continue/);
});

test("a turn-limit check does not change other failure notices", () => {
	assert.equal(failureNotice({ "pi.live": { runFailure: { reason: "aborted" } } }, { verdict: "cap", maxContinues: 1 }), "Stopped by you before an answer was finished.");
});

test("other reasons get a readable notice", () => {
	assert.equal(failureNotice({ "pi.live": { runFailure: { reason: "aborted" } } }), "Stopped by you before an answer was finished.");
	assert.match(failureNotice({ "pi.live": { runFailure: { reason: "faulted", detail: "boom" } } })!, /faulted: boom/);
});
test("modelErrorEntryData sanitizes, caps at 500 chars and omits empty fields (VF1)", () => {
	assert.equal(MODEL_ERROR_KIND, "model-error");
	assert.deepEqual(modelErrorEntryData({ reason: " model_error ", detail: "boom\u0001next", taskId: " t1 " }), { reason: "model_error", detail: "boom next", taskId: "t1" });
	const capped = modelErrorEntryData({ reason: "model_error", detail: "x".repeat(600) });
	assert.equal(typeof capped.detail, "string");
	assert.equal((capped.detail as string).length, 500);
	assert.deepEqual(modelErrorEntryData({ reason: 42, detail: "   ", taskId: "" }), { reason: "model_error" });
	assert.equal((modelErrorEntryData({ reason: "r".repeat(100) }).reason as string).length, 80, "reason caps at 80 chars");
	assert.equal((modelErrorEntryData({ reason: "model_error", taskId: "t".repeat(150) }).taskId as string).length, 100, "taskId caps at 100 chars");
	assert.deepEqual(modelErrorEntryData({ detail: "only detail" }), { reason: "model_error", detail: "only detail" });
	assert.deepEqual(modelErrorEntryCommand({ reason: "model_error", detail: "boom", taskId: "t1" }), { type: "write", entry: { kind: "model-error", data: { reason: "model_error", detail: "boom", taskId: "t1" } } }, "the durable-write command shape (built in notice.ts, not server.ts — protocol F3b)");
});
