// Turn dividers (WA-2): pure helpers in public/views/turn-view.js (numbering is render()'s
// job: count own requests in the loaded window, null number while earlier history exists;
// TURN-FIX: only kind you/spoken user items start a turn, subagent reports and steers join
// the current one), plus statics tying dividers, the pinned bar and its observer into
// app.js/index.html/app.css.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { formatTurnHead, startsTurn, summarizeTurn, turnFirstLine, turnPrNumber } from "../public/views/turn-view.js";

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

test("startsTurn: only your own messages start a turn (TURN-FIX)", () => {
	assert.equal(startsTurn({ cls: "user", kind: "you", text: "hi" }), true);
	assert.equal(startsTurn({ cls: "user", kind: "spoken", text: "hi" }), true, "spoken requests are your own");
	assert.equal(startsTurn({ cls: "user", kind: "subagent", text: "[Background subagent reviewer done] Run r1" }), false, "a delivered report joins the current turn");
	assert.equal(startsTurn({ cls: "user", kind: "steer", text: "nudge" }), false, "a steer is part of the run already going");
	assert.equal(startsTurn({ cls: "tool-result", kind: "subagent", text: "done" }), false);
	assert.equal(startsTurn({ cls: "tool-call", kind: "you", text: "x" }), false, "a present non-user cls never starts a turn, whatever the kind");
	assert.equal(startsTurn({ kind: "you", text: "x" }), true, "bare kind fixtures: kind is authoritative (items() always stamps cls user)");
	assert.equal(startsTurn({ cls: "user", kind: "note", text: "x" }), false);
	assert.equal(startsTurn({}), false);
	assert.equal(startsTurn(null), false);
	assert.equal(startsTurn(undefined), false);
});

test("TURN-FIX fixture: request, report, steer, request number TURN 1 and TURN 2 with one divider each", () => {
	// Item lists per entry, as items() in app.js stamps them: your requests, a delivered
	// background report, a steer inside the run, then your next request.
	const lists = [
		[{ cls: "user", kind: "you", text: "first request" }],
		[{ cls: "user", kind: "subagent", text: "[Background subagent reviewer done] Run r1\nthe answer" }],
		[{ cls: "tool-call", kind: "work", key: "e2:0", tool: "read", args: { path: "a.js" } }],
		[{ cls: "user", kind: "steer", text: "also do this" }],
		[{ cls: "user", kind: "spoken", text: "second request" }],
	];
	// Number by the startsTurn rule (what render()'s turn assignment applies): a starting
	// item increments and opens a turn; anything else stays in the current turn.
	let turnNumber = 0;
	let current = null;
	const assigned = [];
	const toolItemsByTurn = new Map();
	for (const list of lists) {
		const starting = list.find((it) => startsTurn(it));
		if (starting) {
			turnNumber += 1;
			current = turnNumber;
			toolItemsByTurn.set(current, []);
			assigned.push({ turn: current, head: formatTurnHead({ number: current }), firstLine: turnFirstLine(starting.text) });
		} else {
			assigned.push({ turn: current });
			for (const it of list) if (it.key) toolItemsByTurn.get(current)?.push(it);
		}
	}
	assert.deepEqual(
		assigned.map((a) => a.turn),
		[1, 1, 1, 1, 2],
		"the report and the steer stay inside turn 1; the requests are TURN 1 and TURN 2",
	);
	assert.deepEqual(
		assigned.filter((a) => a.head).map((a) => a.head),
		["TURN 1", "TURN 2"],
		"one divider per own request, none for the report or the steer",
	);
	assert.equal(assigned[1].head, undefined, "no divider for the delivered report");
	assert.deepEqual(
		assigned.filter((a) => a.firstLine).map((a) => a.firstLine),
		["first request", "second request"],
		"the pinned turn bar (fed by divider first lines) never shows report text",
	);
	assert.equal(summarizeTurn(toolItemsByTurn.get(1)).steps, 1, "tool work after the report counts toward turn 1");
});

test("dividers and the pinned bar are wired into render, html and css (statics)", () => {
	const root = join(import.meta.dirname, "..");
	const app = readFileSync(join(root, "public", "app.js"), "utf8");
	assert.match(app, /turnOfEntry/, "render assigns turns before the block loop");
	assert.match(app, /`turn:\$\{e\.id \?\? entryIndex\}`/, "divider blocks key on turn:<entryId>");
	assert.match(app, /appState\.hasEarlier \? null : 0/, "number is unknown while earlier history is unloaded");
	assert.match(app, /new IntersectionObserver/, "the pinned bar follows an IntersectionObserver, not scroll work");
	assert.match(app, /observeTurnDividers\(dividerEls\)/, "dividers are (re)observed after each render");
	assert.match(app, /lists\[i\]\.find\(\(it\) => startsTurn\(it\)\)/, "TURN-FIX: render starts a turn only at a startsTurn item");
	assert.match(app, /firstLine: turnFirstLine\(startingItem\.text/, "the divider/pinned-bar first line comes from your own starting item, never a report");
	assert.equal(app.split("turnOfEntry.set").length - 1, 1, "only a starting item is entered in turnOfEntry, so reports/steers get no divider, pinned text or rail tick (all fed by dividerEls)");
	const html = readFileSync(join(root, "public", "index.html"), "utf8");
	assert.match(html, /id="turnbar"/, "the pinned bar element sits above the transcript");
	assert.ok(html.indexOf('id="turnbar"') < html.indexOf('id="transcript"'), "turnbar precedes #transcript");
	const css = readFileSync(join(root, "public", "app.css"), "utf8");
	assert.match(css, /\.turn-divider \{/, "divider styling exists");
	assert.match(css, /\.turnbar\[hidden\] \{ display: none; \}/, "hidden bar takes no space");
});
