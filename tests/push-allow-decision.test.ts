// The Allow always rule for one push-decide, as the server applies it (grantAfterDecision in src/git/push-allowlist.ts).
// main is never granted; a rejection never grants; a decision that did not reach the parked push never grants.
import { test } from "node:test";
import assert from "node:assert/strict";
import { grantAfterDecision } from "../src/git/push-allowlist.ts";

const feature = { branch: "agent/notes-1" };
const main = { branch: "main" };

test("main is never granted, even when requested, approved and delivered", () => {
	assert.equal(grantAfterDecision(main, true, true, true), false);
});

test("a rejection never grants", () => {
	assert.equal(grantAfterDecision(feature, false, true, true), false);
	assert.equal(grantAfterDecision(main, false, true, true), false);
});

test("a decision that was not delivered never grants (stale card)", () => {
	assert.equal(grantAfterDecision(feature, true, true, false), false);
});

test("no grant unless the checkbox was ticked", () => {
	assert.equal(grantAfterDecision(feature, true, false, true), false);
});

test("an approved, delivered, non-main push with the request grants", () => {
	assert.equal(grantAfterDecision(feature, true, true, true), true);
});
