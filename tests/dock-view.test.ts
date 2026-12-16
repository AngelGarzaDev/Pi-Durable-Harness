// Phase 3 dock: pure waiting-count/header helpers (public/views/dock-view.js). Waiting is questions +
// pushes only — queued messages are already on their way and never inflate the header count.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { waitingCount, dockHeaderText } from "../public/views/dock-view.js";

test("waitingCount counts questions + pushes only, queued excluded", () => {
	assert.equal(waitingCount({ questions: [{}, {}], pushes: [{}] }), 3);
	assert.equal(waitingCount({ questions: [], pushes: [] }), 0);
	assert.equal(waitingCount({ questions: [{}], pushes: [], queued: [{}, {}, {}] }), 1, "queued never counts");
	assert.equal(waitingCount({ queued: [{}] }), 0, "queued alone is not waiting for the user");
	assert.equal(waitingCount({ questions: [{}], pushes: [{}, {}], queued: [{}], subagents: [{}] }), 3);
});

test("waitingCount tolerates missing/non-array shapes as 0, per list", () => {
	assert.equal(waitingCount({}), 0);
	assert.equal(waitingCount({ questions: [{}] }), 1, "missing pushes counts 0");
	assert.equal(waitingCount({ pushes: [{}, {}] }), 2, "missing questions counts 0");
	assert.equal(waitingCount({ questions: "nope", pushes: [{}, {}] }), 2, "non-array questions counts 0");
	assert.equal(waitingCount({ questions: [{}], pushes: 3 }), 1, "non-array pushes counts 0");
	assert.equal(waitingCount({ questions: null, pushes: undefined }), 0);
	assert.equal(waitingCount(null), 0);
	assert.equal(waitingCount(undefined), 0);
	assert.equal(waitingCount("nope"), 0);
	assert.equal(waitingCount(42), 0);
	assert.equal(waitingCount([]), 0);
});

test("dockHeaderText names the count for positive integers, null at 0 or invalid", () => {
	assert.equal(dockHeaderText(1), "Waiting for you · 1");
	assert.equal(dockHeaderText(3), "Waiting for you · 3");
	assert.equal(dockHeaderText(0), null);
	assert.equal(dockHeaderText(-1), null);
	assert.equal(dockHeaderText(1.5), null);
	assert.equal(dockHeaderText(Number.NaN), null);
	assert.equal(dockHeaderText(Number.POSITIVE_INFINITY), null);
	assert.equal(dockHeaderText("3"), null);
	assert.equal(dockHeaderText(null), null);
	assert.equal(dockHeaderText(undefined), null);
	assert.equal(dockHeaderText(waitingCount({ questions: [], pushes: [], queued: [{}] })), null, "queued-only dock has no header");
	assert.equal(dockHeaderText(waitingCount({ questions: [{}], pushes: [{}] })), "Waiting for you · 2");
});

test("dock-view.js is served (PUBLIC_FILES) and stays a pure, DOM-free module", () => {
	const root = join(import.meta.dirname, "..");
	const server = readFileSync(join(root, "src", "server.ts"), "utf8");
	// PR7-1 flip: PUBLIC_FILES is built from disk at startup; served-ness is pinned behaviourally in tests/static-files.test.ts (same-strength central coverage).
	const view = readFileSync(join(root, "public", "views", "dock-view.js"), "utf8");
	assert.doesNotMatch(view, /\bdocument\b|\bwindow\b/, "pure module: no DOM access");
});
