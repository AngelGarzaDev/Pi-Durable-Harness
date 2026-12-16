// The folder dialog's Scope select (Phase 3: replaces the old Orchestrator checkbox): folder-only vs whole-workspace,
// loaded from and saved to the folder config, folder scope by default. The folder-level Internet switch sits beside
// it: off by default, saved with the folder config; there is no per-chat internet override any more.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const html = readFileSync(join(root, "public/index.html"), "utf8");
const js = readFileSync(join(root, "public/app.js"), "utf8");
const stateJs = readFileSync(join(root, "public/state.js"), "utf8"); // PR7-3: DOM decls moved to state.js

test("the folder dialog has a Scope select that defaults to this folder only", () => {
	const m = html.match(/<select id="wsscope">/);
	assert.ok(m, "missing #wsscope select");
	assert.match(html, /<option value="folder">This folder only<\/option>/, "folder scope option");
	assert.match(html, /<option value="workspace">Whole workspace<\/option>/, "workspace scope option");
	assert.doesNotMatch(html, /<option value="workspace"[^>]*selected/, "must default to folder scope");
	assert.match(html, /may use the whole workspace/, "needs a one-line explanation");
});

test("app.js loads the scope select and saves it with the folder config", () => {
		// PR7-3 flip: declaration moved app.js -> state.js.
	assert.match(stateJs, /wsScope\s*=\s*\/\*\* @type \{HTMLSelectElement \| null\} \*\/ \(document\.getElementById\("wsscope"\)\)/);
	assert.match(js, /wsScope\.value\s*=\s*msg\.scope \?\? cfg\.scope \?\? "folder"/);
	assert.match(js, /scope:\s*wsScope\.value/);
	assert.doesNotMatch(js, /wsorch|wbrowser|wsOrch|wsBrowser/, "old Orchestrator/Browser checkboxes are gone");
});

// The folder dialog's Internet switch (security audit D2): off by default, saved with the folder config, and says
// chats in this folder reach the internet through the filtered egress proxy (the browser tool follows the same
// switch). Its state is sent with the rest of the folder config.
test("the folder dialog has an Internet switch that is off by default", () => {
	const m = html.match(/<input type="checkbox" id="wsinternet"[^>]*>/);
	assert.ok(m, "missing #wsinternet checkbox");
	assert.doesNotMatch(m[0], /checked/, "must default to off");
	assert.match(html, /Internet access:[^<]*public websites/, "needs a one-line explanation");
	assert.match(html, /<label class="ws-check" title="When on, chats in this folder reach the internet[^\"]*"><input type="checkbox" id="wsinternet"/, "tooltip on the label says folder chats reach the internet through the egress proxy");
});

test("app.js loads the internet switch and saves it with the folder config", () => {
		// PR7-3 flip: declaration moved app.js -> state.js.
	assert.match(stateJs, /wsInternet\s*=\s*\/\*\* @type \{HTMLInputElement \| null\} \*\/ \(document\.getElementById\("wsinternet"\)\)/);
	assert.match(js, /wsInternet\.checked\s*=\s*\(msg\.internet \?\? cfg\.internet\) === true/);
	assert.match(js, /internet:\s*wsInternet\.checked/);
});
