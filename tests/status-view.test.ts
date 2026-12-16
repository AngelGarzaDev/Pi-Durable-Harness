// Header connection status: the dot colour follows the explicit state, never the status text.
import { test } from "node:test";
import assert from "node:assert/strict";
import { statusState } from "../public/views/status-view.js";

test("ok and error states pass through", () => {
	assert.equal(statusState("ok"), "ok");
	assert.equal(statusState("error"), "error");
});

test("off and anything unknown are off", () => {
	assert.equal(statusState("off"), "off");
	assert.equal(statusState("connecting…"), "off");
	assert.equal(statusState("disconnected, reconnecting…"), "off");
	assert.equal(statusState("connected"), "off");
	assert.equal(statusState(""), "off");
	assert.equal(statusState(undefined), "off");
	assert.equal(statusState(null), "off");
	assert.equal(statusState("garbage"), "off");
	assert.equal(statusState(42), "off");
});

test("regression: a former notification string as state is never error", () => {
	// These strings used to be written into the header status line, whose text sniffing
	// painted the connection dot red for every one of them.
	assert.equal(statusState("Browser notifications on — we'll alert you when a chat is waiting."), "off");
	assert.equal(statusState("A browser notification could not be delivered — check this site's notification permission and your browser/OS notification settings (Focus / Do Not Disturb)."), "off");
	assert.equal(statusState("Browser notifications are blocked for this site — a chat is waiting for you, but alerts cannot show."), "off");
	assert.equal(statusState("error: Could not create that folder on the runner."), "off");
	assert.equal(statusState("That question was already answered."), "off");
});
