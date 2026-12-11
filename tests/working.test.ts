import { test } from "node:test";
import assert from "node:assert/strict";
import { isWorking, workingLabel, runningSubagents } from "../src/working.ts";

test("idle when there is no live run", () => {
	assert.equal(isWorking(undefined), false);
	assert.equal(workingLabel(undefined), null);
	assert.equal(isWorking({}), false);
	assert.equal(workingLabel({ "pi.live": {} }), null);
	assert.equal(workingLabel({ "pi.live": { runFailure: { reason: "turn_limit" } } }), null);
	assert.equal(workingLabel({ "pi.agent": { model: {} } }), null);
});

test("a present pi.live.run means working, even with no other fields", () => {
	const docs = { "pi.live": { run: { taskId: "t1", inputs: [], turns: 0 } } };
	assert.equal(isWorking(docs), true);
	assert.equal(workingLabel(docs), "Working…");
});

test("the label names the running tool, and waiting tools", () => {
	const running = { "pi.live": { run: {}, tools: [{ name: "write", status: "running" }] } };
	assert.equal(workingLabel(running), "Working… running write");
	const waiting = { "pi.live": { run: {}, tools: [{ name: "ask_user", status: "waiting" }] } };
	assert.equal(workingLabel(waiting), "Working… waiting on ask_user");
	const doneThenPending = { "pi.live": { run: {}, tools: [{ name: "read", status: "done" }, { name: "bash", status: "pending" }] } };
	assert.equal(workingLabel(doneThenPending), "Working… running bash");
});

test("generation phases get their own labels", () => {
	assert.equal(workingLabel({ "pi.live": { run: {}, generation: { retry: { at: 1, error: "x" } } } }), "Working… retrying after an error");
	assert.equal(workingLabel({ "pi.live": { run: {}, generation: { deferred: { pollAt: 1 } } } }), "Working… waiting for the model");
	assert.equal(workingLabel({ "pi.live": { run: {}, generation: { message: { role: "assistant" } } } }), "Working… writing the answer");
	assert.equal(workingLabel({ "pi.live": { run: {}, generation: { attempt: 1 } } }), "Working… waiting for Claude");
});

test("yield and afterRun are still working (review / keep-going checks)", () => {
	assert.equal(workingLabel({ "pi.live": { run: { yield: { answer: "e1", tasks: [] } } } }), "Working… checking the answer");
	assert.equal(workingLabel({ "pi.live": { run: { afterRun: {} } } }), "Working… finishing up");
});

test("a live compaction with no run is working", () => {
	const docs = { "pi.live": { compactions: [{ taskId: "t1" }] } };
	assert.equal(isWorking(docs), true);
	assert.equal(workingLabel(docs), "Working… compacting");
	assert.equal(isWorking({ "pi.live": { compactions: [] } }), false);
});

test("runningSubagents: a parked delegate slot carries role, task and child chat from its details", () => {
	const docs = {
		"pi.live": {
			run: {},
			tools: [
				{ name: "delegate", status: "sleeping", details: { agent: "researcher", task: "investigate\nthe widgets", conversationId: 42 } },
				{ name: "read", status: "running" },
			],
		},
	};
	assert.deepEqual(runningSubagents(docs), [{ role: "researcher", task: "investigate the widgets", childId: "42", status: "sleeping" }]);
	// The working label names the subagent (and wins over the other running tool), not "waiting on delegate".
	assert.equal(workingLabel(docs), "Working… subagent (researcher) running — investigate the widgets");
});

test("runningSubagents: several delegates are counted and named; detail-less slots stay generic", () => {
	const docs = {
		"pi.live": {
			run: {},
			tools: [
				{ name: "delegate", status: "sleeping", details: { agent: "planner", task: "plan it", conversationId: "1" } },
				{ name: "delegate", status: "running", details: { agent: "oracle", conversationId: 2 } },
				{ name: "delegate", status: "pending" },
			],
		},
	};
	assert.equal(runningSubagents(docs).length, 3);
	assert.equal(workingLabel(docs), "Working… 3 subagents running (subagent (planner), subagent (oracle), subagent)");
	const bare = { "pi.live": { run: {}, tools: [{ name: "delegate", status: "sleeping" }] } };
	assert.deepEqual(runningSubagents(bare), [{ role: null, task: null, childId: null, status: "sleeping" }]);
	assert.equal(workingLabel(bare), "Working… subagent running");
});

test("runningSubagents: finished, other-tool and odd slots count nothing", () => {
	assert.deepEqual(runningSubagents(undefined), []);
	assert.deepEqual(runningSubagents({ "pi.live": { run: {}, tools: [{ name: "delegate", status: "done", details: { agent: "oracle" } }] } }), []);
	assert.deepEqual(runningSubagents({ "pi.live": { run: {}, tools: [{ name: "ask_user", status: "waiting", details: { agent: "oracle" } }] } }), []);
	assert.deepEqual(
		runningSubagents({ "pi.live": { run: {}, tools: [{ name: "delegate", status: "sleeping", details: { agent: "worker", task: 42, conversationId: "nope" } }] } }),
		[{ role: null, task: null, childId: null, status: "sleeping" }],
		"unrecognised role/task/child values are dropped, not echoed",
	);
	// A finished delegate slot does not hijack the label of other work.
	assert.equal(
		workingLabel({ "pi.live": { run: {}, tools: [{ name: "delegate", status: "done" }, { name: "bash", status: "running" }] } }),
		"Working… running bash",
	);
});

test("odd shapes fall back safely instead of throwing", () => {
	assert.equal(workingLabel({ "pi.live": "nope" }), null);
	assert.equal(workingLabel({ "pi.live": { run: {}, tools: "nope" } }), "Working…");
	assert.equal(workingLabel({ "pi.live": { run: {}, tools: [{ status: "running" }] } }), "Working…");
});
