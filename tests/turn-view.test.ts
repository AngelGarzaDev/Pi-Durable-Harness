// Turn dividers (WA-2): pure helpers in public/views/turn-view.js (numbering is render()'s
// job: count pi.user entries in the loaded window, null number while earlier history exists),
// plus statics tying dividers, the pinned bar and its observer into app.js/index.html/app.css.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { formatTurnHead, summarizeTurn, turnFirstLine, turnPrNumber } from "../public/views/turn-view.js";

test("formatTurnHead renders number, steps, edited files and PR", () => {
	assert.equal(formatTurnHead({ number: 13, steps: 9, files: ["a.js", "b.js"], pr: 42 }), "TURN 13 · 9 steps · edited a.js, b.js · #42");
	assert.equal(formatTurnHead({ number: 1, steps: 1, files: [], pr: null }), "TURN 1 · 1 step");
	assert.equal(formatTurnHead({ number: null, steps: 0, files: [], pr: null }), "TURN", "unknown offset shows no number");
	assert.equal(formatTurnHead({ number: 2, steps: 0, files: ["a", "b", "c", "d", "e"], pr: null }), "TURN 2 · edited a, b, c +2 more");
	assert.equal(formatTurnHead(), "TURN");
});

test("summarizeTurn counts tool calls, unique edited files and a push PR number", () => {
	const meta = summarizeTurn([
		{ cls: "tool-call", tool: "read", args: { path: "x.js" } },
		{ cls: "tool-result", tool: "read", text: "contents" },
		{ cls: "tool-call", tool: "edit", args: { path: "a.js" } },
		{ cls: "tool-result", tool: "edit", text: "ok" },
		{ cls: "tool-call", tool: "write", args: { path: "a.js" } },
		{ cls: "tool-call", tool: "github_push", args: {} },
		{ cls: "tool-result", tool: "github_push", text: "opened https://github.com/o/r/pull/77" },
	]);
	assert.deepEqual(meta, { steps: 4, files: ["a.js"], pr: 77 });
	assert.deepEqual(summarizeTurn(undefined), { steps: 0, files: [], pr: null });
	assert.deepEqual(summarizeTurn([null, { cls: "tool-call" }]), { steps: 1, files: [], pr: null });
});

test("turnPrNumber finds PR numbers in push result text only", () => {
	assert.equal(turnPrNumber(["nothing here"]), null);
	assert.equal(turnPrNumber(["see PR #588"]), 588);
	assert.equal(turnPrNumber(["pull request #12 created"]), 12);
	assert.equal(turnPrNumber(undefined), null);
});

test("turnFirstLine takes the first non-empty line, capped", () => {
	assert.equal(turnFirstLine("\n\n  hello world  \nsecond"), "hello world");
	assert.equal(turnFirstLine(""), "");
	assert.equal(turnFirstLine(undefined), "");
	assert.equal(turnFirstLine("x".repeat(100)).length, 80);
	assert.ok(turnFirstLine("x".repeat(100)).endsWith("…"));
});

test("dividers and the pinned bar are wired into render, html and css (statics)", () => {
	const root = join(import.meta.dirname, "..");
	const app = readFileSync(join(root, "public", "app.js"), "utf8");
	assert.match(app, /turnOfEntry/, "render assigns turns before the block loop");
	assert.match(app, /`turn:\$\{e\.id \?\? entryIndex\}`/, "divider blocks key on turn:<entryId>");
	assert.match(app, /appState\.hasEarlier \? null : 0/, "number is unknown while earlier history is unloaded");
	assert.match(app, /new IntersectionObserver/, "the pinned bar follows an IntersectionObserver, not scroll work");
	assert.match(app, /observeTurnDividers\(dividerEls\)/, "dividers are (re)observed after each render");
	const html = readFileSync(join(root, "public", "index.html"), "utf8");
	assert.match(html, /id="turnbar"/, "the pinned bar element sits above the transcript");
	assert.ok(html.indexOf('id="turnbar"') < html.indexOf('id="transcript"'), "turnbar precedes #transcript");
	const css = readFileSync(join(root, "public", "app.css"), "utf8");
	assert.match(css, /\.turn-divider \{/, "divider styling exists");
	assert.match(css, /\.turnbar\[hidden\] \{ display: none; \}/, "hidden bar takes no space");
});
