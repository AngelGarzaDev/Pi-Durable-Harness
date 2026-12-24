// WA-1 kind tags: every transcript item kind maps to exactly one kind class, one icon and one
// pair of CSS tokens (public/views/kind-view.js + kind-icons.js, wired through items() in app.js).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { KINDS, KIND_TOKEN_VARS, kindClass, kindForAssistantPhase, kindForTool, kindForUser, pillKindFor } from "../public/views/kind-view.js";
import { hasKindIcon, kindIcon } from "../public/views/kind-icons.js";
import { pillFor } from "../public/views/event-view.js";

const root = join(import.meta.dirname, "..");

test("kind mapping: user, phase, tool and pill sources", () => {
	assert.equal(kindForUser("[Voice]\nhello there"), "spoken");
	assert.equal(kindForUser("hello there"), "you");
	assert.equal(kindForUser(undefined), "you");
	assert.equal(kindForAssistantPhase("final"), "answer");
	assert.equal(kindForAssistantPhase("interim"), "note");
	assert.equal(kindForAssistantPhase(undefined), "answer");
	assert.equal(kindForTool({ tool: "delegate" }), "subagent");
	assert.equal(kindForTool({ tool: "delegate_wait" }), "subagent");
	assert.equal(kindForTool({ tool: "read", delegate: { agent: "reviewer" } }), "subagent");
	assert.equal(kindForTool({ tool: "read" }), "work");
	assert.equal(kindForTool({ tool: "read", isError: true }), "error");
	assert.equal(kindForTool({}), "work");
	assert.equal(kindForTool({ tool: "ask_user" }), "question");
	assert.equal(kindForTool({ tool: "ask_user", isError: true }), "error");
	assert.equal(pillKindFor("bc.fold"), "fold");
	assert.equal(pillKindFor("bc.unfold"), "fold");
	assert.equal(pillKindFor("pi.compaction"), "fold");
	assert.equal(pillKindFor("keep-going-stop"), "event");
});

test("kindClass validates against the kind list", () => {
	for (const kind of KINDS) assert.equal(kindClass(kind), `kind-${kind}`);
	assert.equal(kindClass("bogus"), "kind-event");
	assert.equal(kindClass(undefined), "kind-event");
});

test("every kind has an inline SVG icon; unknown kinds fall back to the event icon", () => {
	for (const kind of KINDS) {
		assert.ok(hasKindIcon(kind), `${kind} icon exists`);
		assert.match(kindIcon(kind), /<svg viewBox="0 0 24 24"[^>]*aria-hidden="true">/);
	}
	assert.equal(kindIcon("bogus"), kindIcon("event"));
	assert.ok(hasKindIcon("attn"), "needs-you icon exists for WA-6");
});

test("every kind has a colour token and a tint token in app.css", () => {
	const css = readFileSync(join(root, "public", "app.css"), "utf8");
	for (const [kind, token] of Object.entries(KIND_TOKEN_VARS)) {
		assert.ok(css.includes(`${token}:`), `${token} defined for ${kind}`);
		assert.ok(css.includes(`${token}-tint:`), `${token}-tint defined for ${kind}`);
	}
	assert.match(css, /\.kind-icon \{ position: static; grid-column: 1;/, "gutter icon rule exists");
	assert.match(css, /details\.tool\.kind-subagent \{ --tool: var\(--k-subagent\); \}/, "subagent rows take the teal token");
});

test("pillFor carries a kind: folds are folds, everything else is an event", () => {
	assert.equal(pillFor({ kind: "pi.compaction", data: { summary: "s" } })?.kind, "fold");
	assert.equal(
		pillFor({ kind: "bc.fold", data: { startRef: "m1", endRef: "m2", refs: ["m1"], summary: "s" } })?.kind,
		"fold",
	);
	assert.equal(pillFor({ kind: "bc.unfold", data: { refs: ["m1"] } })?.kind, "fold");
	assert.equal(pillFor({ kind: "mystery-kind" })?.kind, "event");
});

test("app.js wires kinds through items(), the box builder and tool rows (statics)", () => {
	const app = readFileSync(join(root, "public", "app.js"), "utf8");
	assert.match(app, /views\/kind-view\.js/, "items() imports the kind helpers");
	assert.match(app, /views\/kind-icons\.js/, "the box builder imports the gutter icons");
	assert.match(app, /kindForUser\(rawUserText\)/, "user items carry their kind (spoken detection)");
	assert.match(app, /kind: kindForAssistantPhase\(phase\)/, "assistant items carry their kind");
	assert.match(app, /kind: kindForTool\(\{ tool: msg\.toolName/, "tool results carry their kind");
	assert.match(app, /b\.name === "ask_user"/, "ask_user calls become question boxes");
	assert.match(app, /msg\.toolName === "ask_user"/, "ask_user results become answer boxes");
	assert.match(app, /kind: "question"/, "ask calls carry kind question");
	assert.match(app, /kind: msg\.isError \? "error" : "question"/, "ask results carry kind question, or error when there was no answer");
	const askResult = app.slice(app.indexOf('msg.toolName === "ask_user"'), app.indexOf("else result.push", app.indexOf('msg.toolName === "ask_user"')));
	assert.doesNotMatch(askResult, /key:/, "ask result items are keyless (not buffered into the work run)");
	const askCall = app.slice(app.indexOf('b.name === "ask_user"'), app.indexOf("else result.push", app.indexOf('b.name === "ask_user"')));
	assert.doesNotMatch(askCall, /key:/, "ask call items are keyless (not buffered into the work run)");
	const cssAsk = readFileSync(join(root, "public", "app.css"), "utf8");
	assert.match(cssAsk, /\.entry > \.kind-question,/, "question rows use the kind gutter grid");
	assert.match(cssAsk, /\.kind-question \{ --kind: var\(--k-question\); \}/, "question rows take the question token");
	assert.match(cssAsk, /\.kind-question \.kind-body \{/, "question rows render as boxes");
	assert.match(cssAsk, /\.kind-question \.kind-body \{ background: var\(--question-bg\); border: 1px solid var\(--question-border\);/, "ASK-BOX-THEME: question boxes use the dock question-card tokens");
	assert.match(cssAsk, /\.tool-result\.kind-question \.kind-body \{ background: var\(--user\); border: 1px solid var\(--user\); color: var\(--user-text\);/, "ASK-BOX-THEME: ask answers use the user bubble tokens");
	assert.match(cssAsk, /\.kind-question > \.kind-icon \{ padding-top: \.55rem; \}/, "ASK-BOX-THEME: question gutter icon aligns with the box headline");
	assert.match(app, /kindClass\(it\.kind\)/, "blocks and tool rows get the kind class");
	assert.match(app, /kindIcon\(it\.kind\)/, "blocks get the gutter icon");
	assert.match(app, /kind: pill\.kind \?\? "event"/, "pills carry the pillFor kind");
});

test("WA-6: needs-you dock tags, queued tag, spoken/steer kind tags (statics)", () => {
	const app = readFileSync(join(root, "public", "app.js"), "utf8");
	assert.match(app, /needs-you-tag/, "push and question cards carry the Needs you tag");
	assert.match(app, /tag\.textContent = "Needs you"/, "push cards are tagged Needs you");
	assert.match(app, /queuedTag\.textContent = "Queued"/, "queued cards carry the Queued tag");
	assert.match(app, /msgLabelText\.textContent = it\.kind === "steer" \? "You · steered mid-run" : "You"/, "steered rows label in the label row");
	assert.match(app, /kindTag\.textContent = "Spoken"/, "spoken rows carry the Spoken tag in the label row");
	assert.match(app, /entry\.data\?\.whenBusy === "steer"/, "steer kind is detected defensively from entry data");
	const css = readFileSync(join(root, "public", "app.css"), "utf8");
	assert.match(css, /\.card-push\.needs-you, \.card-question\.needs-you \{ border-color: var\(--k-attn\);/, "dock cards use the orange needs-you border");
	assert.match(css, /\.card-queued\.kind-you \{ border-left: 3px solid var\(--k-you\); \}/, "queued cards keep the You style");
	assert.doesNotMatch(css, /\.kind-steer[^{]*\{[^}]*outline\s*:/, "steered rows have no dashed outline (owner: removed)");
});
