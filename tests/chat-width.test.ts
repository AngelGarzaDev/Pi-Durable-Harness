// Chats bar width helpers (public/chat-width.js): clamping and reading the saved value.
import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error browser module, plain JS
import * as w from "../public/chat-width.js";

test("clamp keeps the width between 192 and 512 px", () => {
	assert.equal(w.clampChatWidth(100), 192);
	assert.equal(w.clampChatWidth(192), 192);
	assert.equal(w.clampChatWidth(300.4), 300);
	assert.equal(w.clampChatWidth(512), 512);
	assert.equal(w.clampChatWidth(9999), 512);
});

test("clamp falls back to the default for non-numbers", () => {
	assert.equal(w.clampChatWidth("abc"), w.CHAT_WIDTH_DEFAULT);
	assert.equal(w.clampChatWidth(NaN), w.CHAT_WIDTH_DEFAULT);
	assert.equal(w.clampChatWidth(Infinity), w.CHAT_WIDTH_DEFAULT);
});

test("parse: missing or blank saved value gives the default", () => {
	assert.equal(w.parseChatWidth(null), 256);
	assert.equal(w.parseChatWidth(undefined), 256);
	assert.equal(w.parseChatWidth(""), 256);
	assert.equal(w.parseChatWidth("   "), 256);
});

test("parse: a saved value is read and clamped", () => {
	assert.equal(w.parseChatWidth("320"), 320);
	assert.equal(w.parseChatWidth("10"), 192);
	assert.equal(w.parseChatWidth("5000"), 512);
	assert.equal(w.parseChatWidth("junk"), 256);
});
