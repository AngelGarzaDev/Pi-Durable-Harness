// Thinking blocks are signed against the tool list; a mid-chat tool change made them fail with HTTP 400.
// The guard drops them from assistant turns before the last system message. Pure function, no network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { dropThinkingBeforeToolChange } from "../src/agent/message-threads.ts";

const think = { type: "thinking", thinking: "t", thinkingSignature: "sig" };
const text = { type: "text", text: "hi" };
const asst = (content: unknown[]) => ({ role: "assistant", content });

test("no tool change: messages are returned unchanged (same array)", () => {
	const msgs = [{ role: "system", content: "a" }, { role: "user", content: "x" }, asst([think, text])];
	assert.equal(dropThinkingBeforeToolChange(msgs), msgs);
});

test("after a second system message, earlier thinking blocks are dropped, text kept", () => {
	const msgs = [
		{ role: "system", content: "a" },
		{ role: "user", content: "x" },
		asst([think, text]),
		{ role: "system", content: "b" },
		{ role: "user", content: "y" },
	];
	const out = dropThinkingBeforeToolChange(msgs);
	assert.deepEqual(out[2], asst([text]));
	assert.equal(out[3], msgs[3]);
	assert.deepEqual(msgs[2], asst([think, text]), "input is not mutated");
});

test("assistant turns after the last system message keep their thinking", () => {
	const msgs = [{ role: "system", content: "a" }, { role: "system", content: "b" }, asst([think, text])];
	assert.equal(dropThinkingBeforeToolChange(msgs)[2], msgs[2]);
});

test("redacted_thinking is dropped too; string content is left alone", () => {
	const msgs = [
		{ role: "system", content: "a" },
		asst([{ type: "redacted_thinking", data: "d" }, text]),
		{ role: "assistant", content: "plain" },
		{ role: "system", content: "b" },
	];
	const out = dropThinkingBeforeToolChange(msgs);
	assert.deepEqual(out[1], asst([text]));
	assert.equal(out[2], msgs[2]);
});
