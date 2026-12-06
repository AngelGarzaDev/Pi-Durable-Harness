// Header connection status: the dot colour follows the status text.
import { test } from "node:test";
import assert from "node:assert/strict";
import { statusState } from "../public/status-view.js";

test("connected texts are ok, with or without a folder", () => {
	assert.equal(statusState("connected"), "ok");
	assert.equal(statusState("connected · folder demo"), "ok");
});

test("connecting and reconnecting are off", () => {
	assert.equal(statusState("connecting…"), "off");
	assert.equal(statusState("disconnected, reconnecting…"), "off");
	assert.equal(statusState(""), "off");
	assert.equal(statusState(undefined), "off");
});

test("anything else is an error message", () => {
	assert.equal(statusState("error: Could not create that folder on the runner."), "error");
	assert.equal(statusState("That question was already answered."), "error");
});
