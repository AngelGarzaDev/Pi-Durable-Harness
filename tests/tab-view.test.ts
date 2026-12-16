// TAB1/TAB2: pure browser-tab indicator helpers (public/views/tab-view.js) plus its app.js/server wiring.
// Attention (pending questions/push approvals) beats working beats idle; the open chat's view
// overlays replace its map entries so it is never double-counted.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { tabActivityState, tabTitle, TAB_ICONS, iconHref } from "../public/views/tab-view.js";

const IDLE = { kind: "idle", attentionCount: 0, workingCount: 0, questionCount: 0, pushCount: 0, attentionKind: null };

test("tabActivityState precedence: attention beats working beats idle, counts still reported", () => {
	assert.deepEqual(
		tabActivityState({
			workingById: { "1": "Working… running write", "2": "Working… waiting on ask_user" },
			attentionById: { "3": { questions: [{}], pushes: [] } },
		}),
		{ kind: "attention", attentionCount: 1, workingCount: 2, questionCount: 1, pushCount: 0, attentionKind: "question" },
	);
	assert.deepEqual(
		tabActivityState({ workingById: { "1": "Working…" }, attentionById: {} }),
		{ kind: "working", attentionCount: 0, workingCount: 1, questionCount: 0, pushCount: 0, attentionKind: null },
	);
	assert.deepEqual(tabActivityState({ workingById: {}, attentionById: {} }), IDLE);
	assert.deepEqual(tabActivityState(), IDLE);
	assert.deepEqual(tabActivityState({}), IDLE);
});

test("tabActivityState counts questions+pushes across chats (2q+1p=3), pushes-only and generic kinds", () => {
	assert.deepEqual(
		tabActivityState({ attentionById: { "1": { questions: [{}, {}], pushes: [{}] } } }),
		{ kind: "attention", attentionCount: 3, workingCount: 0, questionCount: 2, pushCount: 1, attentionKind: "mixed" },
	);
	assert.deepEqual(
		tabActivityState({ attentionById: { "1": { questions: [{}, {}], pushes: [{}] }, "2": { questions: [{}], pushes: [] } } }),
		{ kind: "attention", attentionCount: 4, workingCount: 0, questionCount: 3, pushCount: 1, attentionKind: "mixed" },
	);
	assert.deepEqual(
		tabActivityState({ attentionById: { "1": { questions: [], pushes: [{}, {}] } } }),
		{ kind: "attention", attentionCount: 2, workingCount: 0, questionCount: 0, pushCount: 2, attentionKind: "push" },
		"pushes-only is its own kind, not mixed",
	);
	assert.deepEqual(
		tabActivityState({ attentionById: { "1": true } }),
		{ kind: "attention", attentionCount: 1, workingCount: 0, questionCount: 0, pushCount: 0, attentionKind: "generic" },
		"a bare true entry counts 1 generic",
	);
	assert.deepEqual(
		tabActivityState({ attentionById: { "1": true, "2": { questions: [{}] } } }),
		{ kind: "attention", attentionCount: 2, workingCount: 0, questionCount: 1, pushCount: 0, attentionKind: "mixed" },
		"generic alongside a question is neither questions-only nor pushes-only",
	);
	assert.equal(tabActivityState({ attentionById: { "1": { questions: "nope", pushes: [{}] } } }).attentionCount, 1, "non-array questions counts 0");
	assert.equal(tabActivityState({ attentionById: { "1": { questions: [{}], pushes: 3 } } }).attentionCount, 1, "non-array pushes counts 0");
	assert.equal(tabActivityState({ attentionById: { "1": { questions: [], pushes: [] } } }).attentionCount, 0);
});

test("tabActivityState accepts Map maps and ignores blank/non-string working labels", () => {
	assert.deepEqual(
		tabActivityState({
			workingById: new Map([[1, "Working…"], [2, "  "], [3, 42], ["4", null]]),
			attentionById: new Map([[1, { questions: [{}], pushes: [] }], ["2", true]]),
		}),
		{ kind: "attention", attentionCount: 2, workingCount: 1, questionCount: 1, pushCount: 0, attentionKind: "mixed" },
	);
	assert.equal(tabActivityState({ workingById: { "1": "   ", "2": "", "3": 42, "4": true, "5": "Working…" } }).workingCount, 1);
	assert.equal(tabActivityState({ workingById: new Map([["1", "Working…"], [2, "Working…"]]) }).kind, "working");
});

test("tabActivityState tolerates odd shapes as idle and never throws", () => {
	const oddInputs = [
		null,
		"nope",
		42,
		[],
		{ workingById: null, attentionById: undefined },
		{ workingById: "nope", attentionById: 42 },
		{ workingById: ["Working…"], attentionById: [{ questions: [{}] }] },
		{
			workingById: { "1": "   ", "2": 42, "3": null, "4": {} },
			attentionById: { "1": "yes", "2": 42, "3": { questions: "no", pushes: 3 }, "4": { questions: null }, "5": [], "6": false },
		},
		{ openId: 1, openWorking: 42, openEntry: { questions: "nope", pushes: null } },
	];
	for (const input of oddInputs) {
		assert.deepEqual(tabActivityState(input), IDLE, `odd input ${JSON.stringify(input)}`);
	}
});

test("tabActivityState overlays replace (never add to) the open chat's map entries", () => {
	// Map entry plus an identical overlay for the same chat counts once, not twice.
	assert.deepEqual(
		tabActivityState({
			attentionById: { "1": { questions: [{ key: "k" }], pushes: [] } },
			openId: 1,
			openEntry: { questions: [{ key: "k" }], pushes: [] },
		}),
		{ kind: "attention", attentionCount: 1, workingCount: 0, questionCount: 1, pushCount: 0, attentionKind: "question" },
	);
	// An empty overlay clears the open chat's map entry entirely.
	assert.deepEqual(
		tabActivityState({
			attentionById: { "1": { questions: [{}], pushes: [{}] } },
			openId: 1,
			openEntry: { questions: [], pushes: [] },
		}),
		IDLE,
		"empty overlay clears the map entry",
	);
	assert.deepEqual(
		tabActivityState({ attentionById: { "1": { questions: [{}] } }, openId: 1, openEntry: {} }),
		IDLE,
		"an entry-less overlay object also replaces (clears) the map entry",
	);
	// The overlay replaces only the open chat: a different chat's entry still counts.
	assert.equal(
		tabActivityState({
			attentionById: { "1": { questions: [{}] }, "2": { questions: [{}] } },
			openId: 1,
			openEntry: { questions: [], pushes: [] },
		}).attentionCount,
		1,
		"overlay for chat 1 does not replace/clear chat 2",
	);
	assert.equal(
		tabActivityState({
			attentionById: { "1": { questions: [{}] }, "2": { questions: [{}] } },
			openId: 2,
			openEntry: { questions: [], pushes: [] },
		}).questionCount,
		1,
		"clearing chat 2 leaves chat 1",
	);
	// An overlay for the open chat counts even when the map has no entry for it.
	assert.equal(tabActivityState({ attentionById: {}, openId: 2, openEntry: { questions: [{}], pushes: [] } }).attentionCount, 1);
	// Overlays match Map keys by string form too.
	assert.deepEqual(
		tabActivityState({ attentionById: new Map([[1, { questions: [{}] }]]), openId: "1", openEntry: { questions: [], pushes: [] } }),
		IDLE,
	);
	// openEntry undefined/null means no overlay: the map entry is used as-is.
	assert.equal(tabActivityState({ attentionById: { "1": { questions: [{}] } }, openId: 1, openEntry: null }).attentionCount, 1);
	assert.equal(tabActivityState({ attentionById: { "1": { questions: [{}] } }, openId: 1 }).attentionCount, 1);
	// With no open chat, overlays are ignored altogether.
	assert.deepEqual(tabActivityState({ attentionById: {}, openId: null, openEntry: { questions: [{}] }, openWorking: "Working…" }), IDLE);
	assert.equal(
		tabActivityState({ attentionById: { "1": { questions: [{}] } }, openId: null, openEntry: { questions: [], pushes: [] } }).attentionCount,
		1,
		"null openId: an empty overlay does not clear any map entry",
	);
});

test("tabActivityState openWorking replaces the map verdict for the open chat only", () => {
	assert.equal(tabActivityState({ workingById: { "1": "Working…" }, openId: 1, openWorking: null }).workingCount, 0, "null replaces a working map entry");
	assert.equal(tabActivityState({ workingById: { "1": "Working…" }, openId: 1 }).workingCount, 1, "undefined uses the map");
	assert.equal(tabActivityState({ workingById: {}, openId: 1, openWorking: "Working… running write" }).workingCount, 1, "string overlay counts when the map has no entry");
	assert.equal(tabActivityState({ workingById: { "1": "" }, openId: 1, openWorking: "Working…" }).workingCount, 1, "string overlay replaces a blank map label");
	assert.equal(tabActivityState({ workingById: { "1": "Working…" }, openId: 1, openWorking: "   " }).workingCount, 0, "blank string overlay is not working");
	assert.equal(
		tabActivityState({ workingById: { "1": "Working…", "2": "Working…" }, openId: 1, openWorking: null }).workingCount,
		1,
		"replacing chat 1 leaves chat 2 working",
	);
	assert.equal(tabActivityState({ workingById: {}, openId: null, openWorking: "Working…" }).workingCount, 0, "ignored when no chat is open");
});

test("tabTitle renders the exact idle/working/question/approval/waiting table", () => {
	const idle = tabActivityState({});
	assert.equal(tabTitle(idle, "Pi Durable"), "Pi Durable");
	assert.equal(tabTitle(idle, "  Custom App  "), "Custom App", "base is trimmed");
	assert.equal(tabTitle(idle, ""), "Pi Durable", "empty base falls back");
	assert.equal(tabTitle(idle, "   "), "Pi Durable", "blank base falls back");
	assert.equal(tabTitle(idle, undefined), "Pi Durable");
	assert.equal(tabTitle(idle, null), "Pi Durable");
	assert.equal(tabTitle(idle, 42), "Pi Durable");

	assert.equal(tabTitle(tabActivityState({ workingById: { "1": "Working…" } }), "Pi Durable"), "Working (1) · Pi Durable");
	assert.equal(tabTitle(tabActivityState({ workingById: { "1": "Working…", "2": "Working…" } }), "Pi Durable"), "Working (2) · Pi Durable");
	assert.equal(tabTitle({ kind: "working", workingCount: 3 }, "  App "), "Working (3) · App");
	assert.equal(tabTitle({ kind: "working", workingCount: 0 }, "App"), "Working (1) · App", "working count is always shown, minimum 1");

	assert.equal(tabTitle(tabActivityState({ attentionById: { "1": { questions: [{}] } } }), "Pi Durable"), "(? 1) Question waiting · Pi Durable");
	assert.equal(tabTitle(tabActivityState({ attentionById: { "1": { questions: [{}, {}, {}] } } }), "Pi Durable"), "(? 3) Questions waiting · Pi Durable");
	assert.equal(tabTitle(tabActivityState({ attentionById: { "1": { pushes: [{}] } } }), "Pi Durable"), "(! 1) Approval waiting · Pi Durable");
	assert.equal(tabTitle(tabActivityState({ attentionById: { "1": { pushes: [{}, {}] } } }), "Pi Durable"), "(! 2) Approvals waiting · Pi Durable");
	assert.equal(
		tabTitle(tabActivityState({ attentionById: { "1": { questions: [{}, {}], pushes: [{}] } } }), "Pi Durable"),
		"(! 3) Waiting · Pi Durable",
		"mixed questions+pushes",
	);
	assert.equal(tabTitle(tabActivityState({ attentionById: { "1": true } }), "Pi Durable"), "(! 1) Waiting · Pi Durable", "generic true entry");
	assert.equal(tabTitle(tabActivityState({ attentionById: { "1": true, "2": true } }), ""), "(! 2) Waiting · Pi Durable", "fallback base in attention titles");

	assert.equal(tabTitle(null, "  App "), "App", "odd state falls back to the trimmed base");
	assert.equal(tabTitle(undefined, ""), "Pi Durable");
	assert.equal(tabTitle({ kind: "something-else" }, "App"), "App", "unknown kind is the bare base");
});

test("TAB_ICONS are the exact static glyphs and iconHref encodes them with an idle fallback", () => {
	const shell = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16" rx="3.5" fill="#161a21"/>`;
	const bubbleIdle = `<path d="M3 2.5h10v8H7l-3 3v-3H3z" fill="none" stroke="#e7e9ee" stroke-width="1.6" stroke-linejoin="round"/>`;
	assert.equal(TAB_ICONS.idle, shell + bubbleIdle + `</svg>`);
	assert.equal(
		TAB_ICONS.working,
		shell + bubbleIdle + `<circle cx="5.5" cy="6.5" r="1.15" fill="#7aa2f7"/><circle cx="8" cy="6.5" r="1.15" fill="#7aa2f7"/><circle cx="10.5" cy="6.5" r="1.15" fill="#7aa2f7"/>` + `</svg>`,
	);
	assert.equal(
		TAB_ICONS.attention,
		shell +
			`<path d="M3 2.5h10v8H7l-3 3v-3H3z" fill="none" stroke="#e7b04b" stroke-width="1.6" stroke-linejoin="round"/>` +
			`<rect x="7.55" y="4.7" width="0.95" height="3.6" fill="#e7b04b"/><circle cx="8" cy="9.6" r="0.75" fill="#e7b04b"/>` +
			`</svg>`,
	);
	assert.deepEqual(Object.keys(TAB_ICONS).sort(), ["attention", "idle", "working"]);

	const prefix = "data:image/svg+xml,";
	const hrefs = ["idle", "working", "attention"].map((kind) => iconHref(kind));
	for (const href of hrefs) assert.ok(href.startsWith(prefix), href);
	assert.equal(new Set(hrefs).size, 3, "three distinct icons");
	assert.equal(iconHref("idle"), prefix + encodeURIComponent(TAB_ICONS.idle));
	assert.equal(iconHref("bogus"), iconHref("idle"), "unknown kind falls back to idle");
	assert.equal(iconHref(undefined), iconHref("idle"));
	assert.equal(iconHref("constructor"), iconHref("idle"), "inherited property names still fall back");

	const decoded = Object.fromEntries(["idle", "working", "attention"].map((kind) => [kind, decodeURIComponent(iconHref(kind).slice(prefix.length))]));
	for (const [kind, svg] of Object.entries(decoded)) {
		assert.equal(svg, TAB_ICONS[kind], `${kind} href round-trips to TAB_ICONS.${kind}`);
		assert.match(svg, /viewBox="0 0 16 16"/);
		assert.match(svg, /M3 2\.5h10v8H7l-3 3v-3H3z/, "bubble path");
		assert.doesNotMatch(svg, /animate|animation|<script|<text/i, `${kind} icon is static and text-free`);
	}
	assert.doesNotMatch(decoded.idle, /<circle /, "idle is just the empty bubble");
	assert.match(decoded.working, /cx="5\.5" cy="6\.5" r="1\.15" fill="#7aa2f7"/);
	assert.match(decoded.working, /cx="8" cy="6\.5" r="1\.15" fill="#7aa2f7"/);
	assert.match(decoded.working, /cx="10\.5" cy="6\.5" r="1\.15" fill="#7aa2f7"/);
	assert.match(decoded.attention, /stroke="#e7b04b"/);
	assert.match(decoded.attention, /<rect x="7\.55" y="4\.7" width="0\.95" height="3\.6" fill="#e7b04b"\/>/);
	assert.match(decoded.attention, /<circle cx="8" cy="9\.6" r="0\.75" fill="#e7b04b"\/>/);
});

test("tab-view.js is served (PUBLIC_FILES) and stays a pure, DOM-free module", () => {
	const root = join(import.meta.dirname, "..");
	const server = readFileSync(join(root, "src", "server.ts"), "utf8");
	// PR7-1 flip: PUBLIC_FILES is built from disk at startup; served-ness is pinned behaviourally in tests/static-files.test.ts (same-strength central coverage).
	const view = readFileSync(join(root, "public", "views", "tab-view.js"), "utf8");
	assert.doesNotMatch(view, /\bdocument\b|\bwindow\b/, "pure module: no DOM access");
});

test("app.js wires the tab indicator: import, one-time base title, map hooks before early returns, view overlay", () => {
	const root = join(import.meta.dirname, "..");
	const app = readFileSync(join(root, "public", "app.js"), "utf8");
	const stateJs = readFileSync(join(root, "public", "state.js"), "utf8");

	// PR7-2 flip (same-strength): view modules moved to public/views/; app.js spec is ./views/<name>.js.
	assert.match(app, /import \{ tabActivityState, tabTitle, iconHref \} from "\.\/views\/tab-view\.js";/, "app.js imports the tab helpers");
	assert.equal(
		(stateJs.match(/const BASE_TITLE = document\.title\.trim\(\) \|\| "Pi Durable";/g) ?? []).length,
		1,
		"BASE_TITLE is captured from the static title exactly once",
	);
	// PR7-3 flip (same-strength): titleEl/BASE_TITLE/crumbEl decls moved app.js -> state.js (order preserved there).
	const titleElIdx = stateJs.indexOf('const titleEl = document.getElementById("title");');
	const baseIdx = stateJs.indexOf('const BASE_TITLE = document.title.trim() || "Pi Durable";');
	assert.ok(titleElIdx > -1 && baseIdx > titleElIdx && baseIdx < stateJs.indexOf("const crumbEl"), "BASE_TITLE is captured right at titleEl (state.js)");
	// PR7-3 flip: overlay lets are appState entries in state.js now.
	assert.match(stateJs, /tabOpenWorking: undefined,\n\ttabOpenEntry: undefined,/, "view overlays start undefined (no view yet)");

	// updateTabIndicator is defined just before noteWorkingMap and called once immediately after.
	const defIdx = app.indexOf("function updateTabIndicator() {");
	assert.ok(defIdx > -1, "updateTabIndicator is defined");
	const defEndIdx = app.indexOf("\n}\nupdateTabIndicator();", defIdx);
	assert.ok(defEndIdx > defIdx, "updateTabIndicator is called once immediately after its definition");
	const noteWorkingIdx = app.indexOf("function noteWorkingMap(", defEndIdx);
	assert.ok(noteWorkingIdx > defEndIdx, "updateTabIndicator sits just before noteWorkingMap");
	assert.doesNotMatch(app.slice(defEndIdx, noteWorkingIdx), /function /, "no other function wedged between updateTabIndicator and noteWorkingMap");

	const body = app.slice(defIdx, defEndIdx);
	// PR7-3 flip: lets are appState.* in the call now (same-strength).
	assert.match(body, /tabActivityState\(\{[\s\S]*workingById: appState\.workingById,[\s\S]*attentionById: appState\.attentionById,[\s\S]*openId: appState\.openId,[\s\S]*openWorking: overlayForOpen \? appState\.tabOpenWorking : undefined,[\s\S]*openEntry: overlayForOpen \? appState\.tabOpenEntry : undefined,/);
	assert.equal((body.match(/document\.title/g) ?? []).length, 1, "the indicator writes the title but never reads it back");
	assert.match(body, /document\.title = tabTitle\(state, BASE_TITLE\);/);
	assert.match(body, /document\.querySelector\('link\[rel="icon"\]'\)/, "existing favicon link is found");
	assert.match(body, /document\.createElement\("link"\)/, "favicon link is created when missing");
	assert.match(body, /appState.tabIconEl\.rel = "icon";/);
	assert.match(body, /appState.tabIconEl\.type = "image\/svg\+xml";/);
	assert.match(body, /document\.head\.appendChild\(appState\.tabIconEl\);/); // PR7-3 flip: tabIconEl is appState.* now
	assert.match(body, /if \(href !== appState.tabIconHref\) \{\s*appState.tabIconHref = href;\s*appState.tabIconEl\.href = href;\s*\}/, "href is assigned only when it changes");
	assert.doesNotMatch(body, /\.remove\(|removeChild/, "idle sets the idle SVG; the link is never removed");

	// noteWorkingMap refreshes the tab right after adopting the new working map.
	assert.match(app, /appState.workingById = nextById \?\? \{\};\n\tupdateTabIndicator\(\);/, "noteWorkingMap updates after appState.workingById assignment");

	// noteAttentionMap refreshes immediately after adopting the attention map, before its early returns.
	assert.match(
		app,
		/appState.attentionById = next && typeof next === "object" && !Array\.isArray\(next\) \? next : \{\};\n\tupdateTabIndicator\(\);/,
		"noteAttentionMap updates right after appState.attentionById assignment",
	);
	const attFnIdx = app.indexOf("function noteAttentionMap(");
	const attCallIdx = app.indexOf("updateTabIndicator();", attFnIdx);
	assert.ok(attCallIdx > attFnIdx && attCallIdx < app.indexOf("return;", attFnIdx), "attention update runs before the first early return");

	// The view handler records both overlays together, tagged with the view's conversation id,
	// after lastQuestions/lastPushes are assigned, then refreshes the tab (reviewer fix: the
	// server sends the initial view BEFORE open, so an untagged overlay would briefly replace
	// the PREVIOUS open chat's map entries on every switch).
	assert.doesNotMatch(app, /showWorking\(msg\.working\);\n\t\ttabOpenWorking/, "working overlay is not set early/non-atomically beside showWorking");
	// PR7-5 flip (same-strength): dispatch is HANDLERS + named handler fns now; anchors are fn names.
	const viewIdx = app.indexOf("function onViewMessage(msg)");
	const lastPushesIdx = app.indexOf("appState.lastPushes = msg.pushes", viewIdx);
	const overlayIdx = app.indexOf("appState.tabOpenConvId = msg.conversationId;", viewIdx);
	const workingOverlayIdx = app.indexOf("appState.tabOpenWorking = msg.working ?? null;", viewIdx);
	const entryOverlayIdx = app.indexOf("appState.tabOpenEntry = { questions: appState.lastQuestions, pushes: appState.lastPushes };", viewIdx);
	const viewCallIdx = app.indexOf("updateTabIndicator();", entryOverlayIdx);
	assert.ok(viewIdx > -1 && lastPushesIdx > viewIdx && overlayIdx > lastPushesIdx && workingOverlayIdx > overlayIdx && entryOverlayIdx > workingOverlayIdx && viewCallIdx > entryOverlayIdx, "both overlays are tagged/set together and applied after appState.lastPushes");
	assert.ok(viewCallIdx < app.indexOf("function onResultKind(msg)", viewIdx), "the view-handler update stays inside the view branch");
	assert.match(body, /const overlayForOpen = appState.tabOpenConvId !== null && appState.openId !== null && String\(appState.tabOpenConvId\) === String\(appState.openId\);/, "overlay applies only while its conversation is the open chat");
	assert.match(body, /openWorking: overlayForOpen \? appState.tabOpenWorking : undefined,/, "working overlay gated on overlayForOpen");
	assert.match(body, /openEntry: overlayForOpen \? appState.tabOpenEntry : undefined,/, "entry overlay gated on overlayForOpen");

	// The open handler refreshes the tab right after openId changes, so a stored
	// view-before-open overlay applies to the chat just opened (and never to the previous one).
	// PR7-5 flip: open branch is onOpenMessage now.
	assert.match(app, /function onOpenMessage\(msg\) \{\n\tappState\.openId = msg\.conversationId;\n\tupdateTabIndicator\(\);/, "open handler updates the tab after appState.openId assignment");

	assert.equal((app.match(/updateTabIndicator\(\);/g) ?? []).length, 5, "load, noteWorkingMap, noteAttentionMap, view handler, and open handler");
});
