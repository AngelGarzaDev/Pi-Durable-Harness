// The model's view of its workspace is one path: the base prompt names no path, and the per-chat location line
// (workspaceLocationText) is the only place that says where the workspace is (see runner/sandbox.ts, src/server.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { INSTRUCTIONS } from "../src/agent/prompt.js";
import { composeInstructions } from "../src/chats/chat-instructions.js";
import { workspaceLocationText } from "../src/folders/agents-md.js";

test("the base prompt carries no generic identity (identity lives in each folder's AGENTS.md)", () => {
	assert.doesNotMatch(INSTRUCTIONS, /helpful assistant|personal web chat|talks to you in a browser/);
	assert.ok(INSTRUCTIONS.startsWith("Your tools:"));
});

test("the base prompt names no workspace path (the location line says it per chat)", () => {
	assert.doesNotMatch(INSTRUCTIONS, /\/workspace/);
});

test("a folder chat's prompt gives its folder path once, in the location line, after the base rules", () => {
	const text = composeInstructions("", workspaceLocationText("notes"));
	assert.deepEqual(text.match(/\/workspace\S*/g), ["/workspace/notes."]);
	assert.ok(text.indexOf("Your workspace for this chat is /workspace/notes.") > INSTRUCTIONS.length - 1);
});

test("a chat with no folder gets the root as its location, and no folder path", () => {
	const text = composeInstructions(undefined, workspaceLocationText(undefined));
	assert.deepEqual(text.match(/\/workspace\S*/g), ["/workspace."]);
});
