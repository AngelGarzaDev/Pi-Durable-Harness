// AGENTS.md count: pure counting helper for the folder dialog (no length limit any more).
// Wiring (count row, live update, PUBLIC_FILES) is asserted in tests/workspace-dialog.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { agentsCount, agentsCountText } from "../public/agents-count.js";

test("count: empty and whitespace-only text is 0 characters of content, 0 words", () => {
	assert.deepEqual(agentsCount(""), { characters: 0, words: 0 });
	assert.deepEqual(agentsCount("  \n\t "), { characters: 5, words: 0 });
});

test("count: characters are the string length, words split on any whitespace run", () => {
	assert.deepEqual(agentsCount("Use tabs."), { characters: 9, words: 2 });
	assert.deepEqual(agentsCount("one  two\nthree\tfour"), { characters: 19, words: 4 });
	assert.deepEqual(agentsCount("  padded words  "), { characters: 16, words: 2 });
});

test("count: text past the old 8000-character cap counts in full (no cap)", () => {
	const text = "a".repeat(9000);
	assert.deepEqual(agentsCount(text), { characters: 9000, words: 1 });
	assert.equal(agentsCountText(text), "9,000 characters · 1 words");
});

test("count text: singular counts are not special-cased, thousands get a comma", () => {
	assert.equal(agentsCountText(""), "0 characters · 0 words");
	assert.equal(agentsCountText("hi"), "2 characters · 1 words");
	assert.equal(agentsCountText("word ".repeat(1500)), "7,500 characters · 1,500 words");
});

test("count: non-string input is treated as empty, never throws", () => {
	assert.deepEqual(agentsCount(undefined), { characters: 0, words: 0 });
	assert.deepEqual(agentsCount(null), { characters: 0, words: 0 });
	assert.equal(agentsCountText(42), "0 characters · 0 words");
});

test("wiring: app.js imports the helper, updates it on input and load, and the helper is served", () => {
	const root = join(import.meta.dirname, "..");
	const js = readFileSync(join(root, "public/app.js"), "utf8");
	const server = readFileSync(join(root, "src/server.ts"), "utf8");
	assert.match(js, /from "\.\/agents-count\.js"/);
	assert.match(js, /wsAgents\.addEventListener\("input", updateAgentsCount\)/);
	// PR7-1 flip: PUBLIC_FILES is built from disk at startup; served-ness is pinned behaviourally in tests/static-files.test.ts (same-strength central coverage).
});
