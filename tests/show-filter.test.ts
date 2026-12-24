// WA-7 show filter + jump rail: pure helpers (show-filter.js, jump-rail.js) and statics
// for the wiring in index.html/app.js/app.css.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { normalizeShowMode, readShowMode, showFilterClass, showFilterKey, writeShowMode, boxesExpandedByDefault } from "../public/views/show-filter.js";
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

test("boxesExpandedByDefault is true only in Everything mode (OPEN-1)", () => {
	assert.equal(boxesExpandedByDefault("everything"), true);
	assert.equal(boxesExpandedByDefault("conversation"), false);
	assert.equal(boxesExpandedByDefault("problems"), false);
	assert.equal(boxesExpandedByDefault("bogus"), true, "unknown modes normalise to everything first");
	assert.equal(boxesExpandedByDefault(null), true);
	assert.equal(boxesExpandedByDefault(undefined), true);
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
	assert.match(css, /#transcript\.show-conversation :is\(\.kind-work, \.kind-thinking, \.kind-note, \.kind-event, \.kind-subagent, \.kind-fold\) \{ display: none; \}/, "Conversation hides work/thinking/notes/events/subagents/folds by class (failed runs hidden too; Problems keeps them)");
	assert.match(css, /#transcript\.show-problems \.kind-work:not\(\.run-has-error\) \{ display: none; \}/, "Problems keeps only runs with failed steps");
	assert.match(css, /#transcript\.show-problems \.kind-event:not\(\.pill-fail\) \{ display: none; \}/, "Problems keeps failed review/turn-limit pills");
	assert.match(css, /#jumbrail \{ display: none; \}/, "the rail is hidden at phone width (inside the existing last 760px block)");
});

test("OPEN-1: every transcript box builder defaults open in Everything, manual closes win for runs/tool rows (statics)", () => {
	const root = join(import.meta.dirname, "..");
	const app = readFileSync(join(root, "public", "app.js"), "utf8");
	const state = readFileSync(join(root, "public", "state.js"), "utf8");
	assert.match(app, /import \{ normalizeShowMode, readShowMode, showFilterClass, writeShowMode, boxesExpandedByDefault \} from "\.\/views\/show-filter\.js";/, "app.js imports the default-open helper");
	assert.match(state, /export const closedTools = new Set\(\);/, "state.js carries the manual-close set for tool rows");
	assert.match(state, /export const closedRuns = new Set\(\);/, "state.js carries the manual-close set for runs");
	assert.match(app, /const createdOpen = !closedTools\.has\(it\.key\) && \(openTools\.has\(it\.key\) \|\| boxesExpandedByDefault\(showFilterMode\)\);/, "tool rows open by default in Everything unless manually closed");
	assert.match(app, /row\.open = createdOpen;/, "tool row starts at the computed creation state");
	assert.match(app, /if \(row\.open === createdOpen\) return;/, "the creation toggle echo is swallowed so a default-open is not recorded as a manual open (review LOW-1)");
	assert.match(app, /if \(row\.open\) \{ openTools\.add\(it\.key\); closedTools\.delete\(it\.key\); \}/, "opening a tool row records the manual open and clears the manual close");
	assert.match(app, /else \{ openTools\.delete\(it\.key\); closedTools\.add\(it\.key\); \}/, "closing a tool row records the manual close");
	assert.match(app, /const createdOpen = !closedRuns\.has\(runKey\) && \(runOpen\.has\(runKey\) \|\| boxesExpandedByDefault\(showFilterMode\)\);/, "runs open by default in Everything unless manually closed");
	assert.match(app, /run\.open = createdOpen;/, "run starts at the computed creation state");
	assert.match(app, /if \(run\.open === createdOpen\) return;/, "the creation toggle echo is swallowed for runs too (review LOW-1)");
	assert.match(app, /if \(run\.open\) \{ runOpen\.add\(runKey\); closedRuns\.delete\(runKey\); \}/, "opening a run records the manual open and clears the manual close");
	assert.match(app, /else \{ runOpen\.delete\(runKey\); closedRuns\.add\(runKey\); \}/, "closing a run records the manual close");
	assert.match(app, /fold\.open = boxesExpandedByDefault\(showFilterMode\);/, "fold summaries open by default in Everything");
	assert.match(app, /pill\.open = boxesExpandedByDefault\(showFilterMode\);/, "event pills open by default in Everything");
	assert.match(app, /det\.open = boxesExpandedByDefault\(showFilterMode\); \/\/ OPEN-1: subagent reports start expanded in Everything/, "subagent reports open by default in Everything");
});
