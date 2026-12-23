// WA-7 show filter + jump rail: pure helpers (show-filter.js, jump-rail.js) and statics
// for the wiring in index.html/app.js/app.css.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { normalizeShowMode, readShowMode, showFilterClass, showFilterKey, writeShowMode } from "../public/views/show-filter.js";
import { jumpTicks, tickClass } from "../public/views/jump-rail.js";

test("show modes normalise to everything on anything unknown", () => {
	assert.equal(normalizeShowMode("everything"), "everything");
	assert.equal(normalizeShowMode("conversation"), "conversation");
	assert.equal(normalizeShowMode("problems"), "problems");
	assert.equal(normalizeShowMode("bogus"), "everything");
	assert.equal(normalizeShowMode(null), "everything");
	assert.equal(normalizeShowMode(undefined), "everything");
	assert.equal(showFilterClass("problems"), "show-problems");
	assert.equal(showFilterClass("bogus"), "show-everything");
	assert.equal(showFilterKey(42), "showfilter:42");
});

test("show mode storage is per chat and guarded against throwing storage", () => {
	const store = new Map();
	const storage = {
		getItem: (k) => store.get(k) ?? null,
		setItem: (k, v) => store.set(k, v),
	};
	writeShowMode(storage, 1, "problems");
	assert.equal(readShowMode(storage, 1), "problems");
	assert.equal(readShowMode(storage, 2), "everything", "another chat keeps its own (default) mode");
	writeShowMode(storage, 1, "bogus");
	assert.equal(readShowMode(storage, 1), "everything", "invalid stored values normalise on read");
	const throwing = {
		getItem: () => {
			throw new Error("blocked");
		},
		setItem: () => {
			throw new Error("blocked");
		},
	};
	assert.equal(readShowMode(throwing, 1), "everything");
	writeShowMode(throwing, 1, "problems");
});

test("jumpTicks positions turn/fold/error ticks and adds earlier/needsyou synthetics", () => {
	assert.deepEqual(jumpTicks([], {}), []);
	assert.deepEqual(
		jumpTicks(
			[
				{ target: "turn-1", kind: "turn" },
				{ target: "n2", kind: "fold" },
				{ target: "n3", kind: "error" },
			],
			{},
		),
		[
			{ target: "turn-1", kind: "turn", pos: 0 },
			{ target: "n2", kind: "fold", pos: 0.5 },
			{ target: "n3", kind: "error", pos: 1 },
		],
	);
	assert.deepEqual(
		jumpTicks([{ target: "turn-9", kind: "turn" }], { hasEarlier: true, needsYou: true }).map((t) => t.kind),
		["earlier", "turn", "needsyou"],
	);
	assert.equal(jumpTicks([{ target: "turn-9", kind: "turn" }], {})[0].pos, 0, "a single tick sits at pos 0");
	assert.equal(tickClass("fold"), "jump-tick tick-fold");
	assert.equal(tickClass("needsyou"), "jump-tick tick-needsyou");
});

test("show filter and jump rail are wired end to end (statics)", () => {
	const root = join(import.meta.dirname, "..");
	const html = readFileSync(join(root, "public", "index.html"), "utf8");
	const app = readFileSync(join(root, "public", "app.js"), "utf8");
	const css = readFileSync(join(root, "public", "app.css"), "utf8");
	assert.match(html, /id="showfilter"/, "the Show control sits above the transcript");
	assert.match(html, /data-show="conversation"/, "Conversation mode button exists");
	assert.match(html, /data-show="problems"/, "Problems mode button exists");
	assert.match(html, /id="jumbrail"/, "the jump rail nav exists");
	assert.match(app, /applyShowFilter\(conversationId\)/, "render applies the per-chat stored mode");
	assert.match(app, /writeShowMode\(localStorage, showFilterChatId/, "choosing a mode persists it per chat");
	assert.match(app, /renderJumpRail\(ordered, dividerEls\)/, "the rail refreshes after every render");
	assert.match(app, /run-has-error/, "runs with failed steps are marked for Problems mode");
	assert.match(css, /#transcript\.show-conversation :is\(\.kind-work:not\(\.run-has-error\), \.kind-thinking, \.kind-note, \.kind-event, \.kind-subagent, \.kind-fold\) \{ display: none; \}/, "Conversation hides work/thinking/notes/events/subagents/folds by class only (failed runs stay visible)");
	assert.match(css, /#transcript\.show-problems \.kind-work:not\(\.run-has-error\) \{ display: none; \}/, "Problems keeps only runs with failed steps");
	assert.match(css, /#transcript\.show-problems \.kind-event:not\(\.pill-fail\) \{ display: none; \}/, "Problems keeps failed review/turn-limit pills");
	assert.match(css, /#jumbrail \{ display: none; \}/, "the rail is hidden at phone width (inside the existing last 760px block)");
});
