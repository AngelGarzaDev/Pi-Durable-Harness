// WA-7 show filter + jump rail: pure helpers (show-filter.js, jump-rail.js) and statics
// for the wiring in index.html/app.js/app.css.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SHOW_MODES, normalizeShowMode, readShowMode, showFilterClass, showFilterKey, writeShowMode, boxesExpandedByDefault } from "../public/views/show-filter.js";
import { KINDS, kindClass } from "../public/views/kind-view.js";
import { jumpTicks, tickClass } from "../public/views/jump-rail.js";

test("show modes normalise to everything on anything unknown", () => {
	assert.equal(normalizeShowMode("everything"), "everything");
	assert.equal(normalizeShowMode("conversation"), "conversation");
	assert.equal(normalizeShowMode("problems"), "problems");
	assert.equal(normalizeShowMode("bogus"), "everything");
	assert.equal(normalizeShowMode(null), "everything");
	assert.equal(normalizeShowMode(undefined), "everything");
	assert.equal(showFilterClass("everything"), "show-everything");
	assert.equal(showFilterClass("conversation"), "show-conversation");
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

test("FILTER-INTEGRATION-PIN: paint target, mode mapping and renderer kinds match the CSS hide lists", () => {
	const root = join(import.meta.dirname, "..");
	const html = readFileSync(join(root, "public", "index.html"), "utf8");
	const app = readFileSync(join(root, "public", "app.js"), "utf8");
	const css = readFileSync(join(root, "public", "app.css"), "utf8");
	const state = readFileSync(join(root, "public", "state.js"), "utf8");

	// Mode mapping (behavioral): every SHOW_MODES entry paints its own show-* class.
	assert.deepEqual(SHOW_MODES, ["everything", "conversation", "problems"], "show modes in canonical order");
	for (const mode of SHOW_MODES) assert.equal(showFilterClass(mode), "show-" + mode, "mode " + mode + " paints show-" + mode);

	// Buttons join: the HTML data-show values are exactly SHOW_MODES, in order.
	const buttonModes = [...html.matchAll(/data-show="([^"]+)"/g)].map((m) => m[1]);
	assert.deepEqual(buttonModes, SHOW_MODES, "data-show buttons match SHOW_MODES exactly");

	// Paint target identity: out is #transcript, imported from state.js, and paintShowFilter paints the show-* classes onto out.
	assert.match(state, /export const out = document\.getElementById\("transcript"\)/, "out is the #transcript element (state.js)");
	assert.match(html, /id="transcript"/, "the transcript element exists in index.html");
	assert.match(app, /import \{[^}]*\bout\b[^}]*\} from "\.\/state\.js"/s, "app.js imports out from state.js");
	const paintStart = app.indexOf("function paintShowFilter()");
	assert.ok(paintStart >= 0, "paintShowFilter exists in app.js");
	const paintEnd = app.indexOf("function applyShowFilter", paintStart);
	assert.ok(paintEnd > paintStart, "paintShowFilter body ends before applyShowFilter");
	const paint = app.slice(paintStart, paintEnd);
	assert.match(paint, /out\.classList\.remove\("show-everything", "show-conversation", "show-problems"\)/, "paint clears every show-* class from out");
	assert.match(paint, /out\.classList\.add\(showFilterClass\(showFilterMode\)\)/, "paint adds the mapped show class to out");

	// CSS hide lists parsed as sets (the exact-text pins above still pin formatting and order).
	const isList = (marker) => {
		const start = css.indexOf(marker);
		assert.ok(start >= 0, "CSS rule present: " + marker);
		const from = start + marker.length;
		const to = css.indexOf(")", from);
		assert.ok(to > from, "CSS :is list closes: " + marker);
		return css.slice(from, to).split(",").map((s) => s.trim().replace(/^\.kind-/, "")).sort();
	};
	const conversationHidden = isList("#transcript.show-conversation :is(");
	assert.deepEqual(conversationHidden, ["event", "fold", "note", "subagent", "thinking", "work"], "conversation hide list (failed runs included via plain .kind-work)");
	const problemsAlwaysHidden = isList("#transcript.show-problems :is(");
	assert.deepEqual(problemsAlwaysHidden, ["answer", "fold", "note", "question", "spoken", "steer", "thinking", "you"], "problems always-hide list");

	// Conditional problems rules (work/event already exact-pinned above; pin the rest here).
	assert.match(css, /#transcript\.show-problems \.kind-subagent\[data-report-status="done"\],\n#transcript\.show-problems \.kind-subagent\[data-report-status="finished"\] \{ display: none; \}/, "problems hides finished subagent reports (done and finished statuses)");
	assert.match(css, /#transcript\.show-conversation \.live-entry, #transcript\.show-problems \.live-entry \{ display: none; \}/, "live wrapper hidden in both filtered modes");
	assert.doesNotMatch(css, /#transcript\.show-everything/, "everything mode has no CSS hide rules by design");

	// Partition: every KINDS entry is classified in each filtered mode, so a new kind fails here until classified.
	assert.deepEqual(KINDS.filter((k) => !conversationHidden.includes(k)).sort(), ["answer", "error", "question", "spoken", "steer", "you"], "conversation keeps only the conversational kinds plus error (see ancestry pins below)");
	assert.deepEqual(KINDS.filter((k) => !problemsAlwaysHidden.includes(k)).sort(), ["error", "event", "subagent", "work"], "problems always-hide list leaves only conditionally-kept kinds");
	for (const kind of [...conversationHidden, ...problemsAlwaysHidden]) {
		assert.ok(KINDS.includes(kind), "CSS-listed kind " + kind + " is a renderer kind");
		assert.equal(kindClass(kind), "kind-" + kind, "kindClass(" + kind + ") round-trips");
	}

	// error ancestry: error rows are buffered inside kind-work runs, so conversation mode hides them via the run row (and problems keeps them via run-has-error).
	assert.match(app, /run\.className = "run kind-work"/, "short work rows carry kind-work");
	assert.match(app, /row\.className = "entry run-row kind-work"/, "run rows carry kind-work");
	assert.match(app, /row\.className = "entry run-row kind-work" \+ \(summary\.errors > 0 \? " run-has-error" : ""\)/, "run rows carry run-has-error exactly when the run has errors");
	assert.match(app, /classList\.add\("run-has-error"\)/, "failed short runs are marked run-has-error");
	assert.match(app, /div\.className = "thinking kind-thinking"/, "live thinking carries kind-thinking (in the conversation hide list)");
	assert.match(app, /div\.className = "assistant interim kind-note live-text"/, "live interim text carries kind-note (in the conversation hide list)");
});
