import { test } from "node:test";
import assert from "node:assert/strict";
import { isWorking, workingLabel } from "../src/agent/working.ts";
import { WorkingTracker } from "../src/agent/working-watch.ts";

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

test("codemode active with a running nested tool names the nested tool; otherwise unchanged", () => {
	const nested = [{ callId: "c1/c1", parentCallId: "c1", name: "bash", status: "running" }];
	assert.equal(
		workingLabel({ "pi.live": { run: {}, tools: [{ name: "codemode", status: "running", callId: "c1" }], nestedTools: nested } }),
		"Working… running codemode · bash",
	);
	// Codemode active without a running nested slot: existing label, byte-identical.
	assert.equal(workingLabel({ "pi.live": { run: {}, tools: [{ name: "codemode", status: "running", callId: "c1" }] } }), "Working… running codemode");
	assert.equal(
		workingLabel({ "pi.live": { run: {}, tools: [{ name: "codemode", status: "running", callId: "c1" }], nestedTools: [{ name: "bash", status: "done" }] } }),
		"Working… running codemode",
	);
	// Non-codemode chats ignore nestedTools entirely.
	assert.equal(
		workingLabel({ "pi.live": { run: {}, tools: [{ name: "write", status: "running" }], nestedTools: nested } }),
		"Working… running write",
	);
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

test("odd shapes fall back safely instead of throwing", () => {
	assert.equal(workingLabel({ "pi.live": "nope" }), null);
	assert.equal(workingLabel({ "pi.live": { run: {}, tools: "nope" } }), "Working…");
	assert.equal(workingLabel({ "pi.live": { run: {}, tools: [{ status: "running" }] } }), "Working…");
});

// Card 4D: the tracker derives the failed marker from pi.live.runFailure (via failureNotice),
// broadcasts on a NEW failure while idle, clears it when a new run starts, and fires onIdle once
// per working->idle edge. A fake LiveSource drives the tracker without a harness.
test("WorkingTracker derives/clears failed, broadcasts new failures, and onIdle fires once per edge (Card 4D)", async () => {
	const failure1 = { runFailure: { reason: "model_error", detail: "boom one" } };
	const failure2 = { runFailure: { reason: "model_error", detail: "boom two" } };
	let emit: ((live: unknown) => void) | undefined;
	const watch = {
		value: {} as unknown,
		start: (cb: (call: { kind: string; value: unknown }) => void) => { emit = (live) => cb({ kind: "value", value: live }); },
		stop: async () => {},
	};
	let flips = 0;
	const idleIds: number[] = [];
	const tracker = new WorkingTracker(
		{
			watchDoc: async () => watch as never,
			snapshotLive: async () => undefined,
		},
		() => { flips += 1; },
		{ onIdle: (id) => idleIds.push(id) },
	);
	await tracker.refresh([1]);
	assert.deepEqual(tracker.failedMap(), {}, "no failure at attach");
	assert.equal(flips, 0);
	assert.ok(emit, "watch started");

	// A new failure while already idle broadcasts (message change), but is not a working->idle edge.
	emit(failure1);
	assert.match(tracker.failedMap()["1"] ?? "", /boom one/, "failure derived via failureNotice");
	assert.equal(flips, 1, "new failure while idle marks the entry changed");
	assert.deepEqual(idleIds, [], "no onIdle without a working->idle edge");
	emit(failure1);
	assert.equal(flips, 1, "the same failure again does not re-broadcast");
	emit(failure2);
	assert.match(tracker.failedMap()["1"] ?? "", /boom two/, "a changed failure message replaces the old one");
	assert.equal(flips, 2, "a NEW failure (message change) broadcasts again");

	// A new run goes working: the old failure clears, onIdle has still not fired.
	emit({ run: {}, runFailure: { reason: "model_error", detail: "boom two" } });
	assert.equal(tracker.label(1), "Working…");
	assert.deepEqual(tracker.failedMap(), {}, "failed cleared when the entry goes working again");
	assert.deepEqual(idleIds, []);
	const flipsAtWorking = flips;

	// Working -> idle with no failure: onIdle fires exactly once for this edge.
	emit({});
	assert.deepEqual(idleIds, [1], "onIdle fires once on the working->idle edge");
	assert.equal(flips, flipsAtWorking + 1, "the edge broadcasts");
	emit({});
	assert.deepEqual(idleIds, [1], "staying idle does not re-fire onIdle");
	assert.equal(flips, flipsAtWorking + 1, "staying idle without changes does not re-broadcast");

	// Second cycle: working again, then idle WITH a failure -> onIdle fires again (once per edge).
	emit({ run: {} });
	emit(failure1);
	assert.deepEqual(idleIds, [1, 1], "each working->idle edge fires onIdle once");
	assert.match(tracker.failedMap()["1"] ?? "", /boom one/);
	await tracker.stopAll();
});

test("WorkingTracker seeds failed from the initial live doc without firing onIdle (Card 4D)", async () => {
	const idleIds: number[] = [];
	const tracker = new WorkingTracker(
		{
			watchDoc: async () => undefined,
			snapshotLive: async () => ({ runFailure: { reason: "aborted" } }) as never,
		},
		() => { throw new Error("attach must not broadcast"); },
		{ onIdle: (id) => idleIds.push(id) },
	);
	await tracker.refresh([9]);
	assert.equal(tracker.failedMap()["9"], "Stopped by you before an answer was finished.");
	assert.deepEqual(idleIds, [], "seeding is not a working->idle edge");
	await tracker.stopAll();
});
