// The sidebar × button is hidden until its row is hovered, and the chat
// title sizes to its text so the × sits right after it (not at the row edge).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const html = readFileSync(join(import.meta.dirname, "..", "public", "index.html"), "utf8");

test("the chat delete button is invisible until its row is hovered", () => {
	const rule = html.match(/#chats button\.chat-del \{[^}]*\}/)?.[0] ?? "";
	assert.match(rule, /opacity:\s*0\b/, "chat-del must start at opacity 0");
	assert.match(html, /#chats \.chat-row:hover button\.chat-del[^{]*\{\s*opacity:\s*1/);
});

test("the delete button stays reachable by keyboard", () => {
	assert.match(html, /#chats button\.chat-del:focus-visible[^{]*\{\s*opacity:\s*1/);
});

test("the chat title does not stretch, so × follows the text", () => {
	assert.match(html, /#chats \.chat-row button\.chat \{ flex: 0 1 auto;/);
	assert.doesNotMatch(html, /#chats \.chat-row button\.chat \{ flex: 1;/);
});
