// Folder (workspace) settings in the Settings Folders panel (Phase 6 Card 6C; was the #wsdlg dialog): grouped sections, every control still present once, save behaviour unchanged.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const html = readFileSync(join(root, "public/index.html"), "utf8");
const css = readFileSync(join(root, "public/app.css"), "utf8");
const js = readFileSync(join(root, "public/app.js"), "utf8");
const stateJs = readFileSync(join(root, "public/state.js"), "utf8"); // PR7-3: DOM decls moved to state.js

// The Folders panel segment (Card 6C replaced the standalone #wsdlg dialog): from the folders
// panel section to the about panel that follows it.
const panel = html.slice(html.indexOf('<section data-panel="folders"'), html.indexOf('<section class="settings-panel" data-panel="about"'));

test("the folder settings are grouped into the labeled sections in order (Files upload section removed as redundant with composer Attach)", () => {
	// Card 4A deliberate flip: #wsagentscount now lives inside the Rules h3, so that heading's
	// leading text ends with the space before the count span; trim captures the label itself.
	const headings = [...panel.matchAll(/<h3[^>]*>(.*?)<\/h3>/gs)].map((m) => m[1].replace(/<[^>]+>/g, "").trim());
	assert.deepEqual(headings, [
		"Model and limits",
		"Tools and access",
		"Rules — AGENTS.md in this folder",
		"Rename this folder",
		"Delete this folder",
	]);
	assert.doesNotMatch(panel, /Files — upload to this workspace/, "redundant Settings upload section removed");
	assert.doesNotMatch(panel, /id="wsupload"|id="wsuploaddir"|id="wsuploadmsg"|id="wsuploadform"/, "no Settings upload controls remain in the Folders panel");
	assert.match(html, /id="attachfile"/, "composer Attach file input remains");
	assert.match(html, /id="attachdirpick"/, "composer Attach folder input remains");
	assert.match(panel, /class="ws-section"/);
	assert.match(css, /\.ws-section \{/);
	assert.match(css, /\.ws-grid \{/);
	assert.match(css, /\.ws-check, \.ws-panel \.ws-section > label\[title\] \{/);
});

test("every control app.js uses for the Folders panel exists exactly once", () => {
	const ids = [
		"wsfoldernav", "wsfolderbody", "wsfolderempty", "wstitle", "wscfgform", "wsmodel", "wsmodelprovider", "wsthinking", // wsfolderselect removed by Card 4C (per-folder nav buttons in #wsfoldernav)
		"wslimit", "wsmaxturns", "wsmcp", "wscfgmsg", "wsvoice", "wsscope", "wsinternet", "wspushallow", "wscodemode",
		"wsagentsform", "wsagents", "wsagentscount", "wsagentsmsg", "wsrename", "wsrenamemsg", "wsrenamehint", "wsnewname", "wsdelete", "wsdeletemsg", "wsdeletehint", "wsfooter", "wssaveall", "wsclose",
	];
	for (const id of ids) {
		const n = [...html.matchAll(new RegExp(`id="${id}"`, "g"))].length;
		assert.equal(n, 1, `#${id} should appear once, found ${n}`);
	}
});

test("each control sits in its own section", () => {
	const slice = (from: string, to: string) => panel.slice(panel.indexOf(from), panel.indexOf(to));
	const model = slice("Model and limits", "Tools and access");
	for (const id of ["wsmodel", "wsthinking", "wslimit", "wsmaxturns"]) assert.match(model, new RegExp(`id="${id}"`), `#${id} in Model and limits`);
	const access = slice("Tools and access", "Rules — AGENTS.md");
	for (const id of ["wsmcp", "wsvoice", "wsscope", "wsinternet", "wspushallow", "wscodemode"]) assert.match(access, new RegExp(`id="${id}"`), `#${id} in Tools and access`);
	const rules = slice("Rules — AGENTS.md", "Rename this folder");
	assert.match(rules, /id="wsagents"/);
	// Card 4A deliberate flip (was: count at the bottom of the Rules box): #wsagentscount moved
	// into the Rules heading, keeping the exact substring "Rules — AGENTS.md in this folder".
	assert.match(rules, /Rules — AGENTS\.md in this folder\s*<span id="wsagentscount"/, "the character/word count sits in the Rules heading");
	assert.ok(rules.includes("Rules — AGENTS.md in this folder"), "the pinned heading substring is intact");
	assert.doesNotMatch(rules, /maxlength/, "the AGENTS.md textarea has no maxlength (limit removed)");
	assert.doesNotMatch(panel, /id="wsupload"|id="wsuploaddir"/, "upload controls no longer live in the Folders panel (composer Attach replaced them)");
});

test("pushes without asking: the checkbox loads from and saves to the folder config", () => {
		// PR7-3 flip: declaration moved app.js -> state.js.
	assert.match(stateJs, /wsPushAllow\s*=\s*\/\*\* @type \{HTMLInputElement \| null\} \*\/ \(document\.getElementById\("wspushallow"\)\)/);
	assert.match(js, /wsPushAllow\.checked = cfg\.pushWithoutAsking === true/);
	assert.match(js, /pushWithoutAsking: wsPushAllow\.checked/);
	assert.match(panel, /Pushes without asking: every chat in this folder may push non-main branches without asking/);
});

test("codemode: the checkbox loads from and saves to the folder config, beside pushes without asking", () => {
	assert.equal([...html.matchAll(/id="wscodemode"/g)].length, 1, 'id="wscodemode" appears exactly once');
	assert.ok(panel.indexOf('id="wspushallow"') < panel.indexOf('id="wscodemode"'), "#wscodemode sits immediately beside #wspushallow in Tools and access");
	assert.doesNotMatch(panel.slice(panel.indexOf('id="wspushallow"'), panel.indexOf('id="wscodemode"')), /id="(?!wspushallow")/, "no other control sits between #wspushallow and #wscodemode");
		// PR7-3 flip: declaration moved app.js -> state.js.
	assert.match(stateJs, /wsCodemode\s*=\s*\/\*\* @type \{HTMLInputElement \| null\} \*\/ \(document\.getElementById\("wscodemode"\)\)/);
	assert.match(js, /wsCodemode\.checked = msg\.codemode === true/);
	assert.match(js, /codemode: wsCodemode\.checked/);
	assert.match(panel, /Codemode: chats in this folder are offered only the codemode funnel/);
	assert.match(panel, /On \(default\)/);
});

test("codemode transcript: a codemode result renders its details.calls nested lines", () => {
	// Source pin (no DOM harness for app.js items()): the codemode result branch reads
	// details.calls via codemodeCallLines and lists name + status/error per nested call.
	assert.match(js, /function codemodeCallLines\(details\)/);
	assert.match(js, /Array\.isArray\(details\.calls\)/);
	assert.match(js, /msg\.toolName === "codemode" && codemodeCallLines\(msg\.details\)\.length > 0/);
	assert.match(js, /codemode calls:/);
	assert.match(js, /typeof call\.status === "string"/);
	assert.match(js, /typeof call\.error === "string"/);
});

test("the count updates live as the user types and when the file loads", () => {
	assert.match(js, /wsAgents\.addEventListener\("input", updateAgentsCount\)/);
	assert.match(js, /agentsCountText\(wsAgents\.value\)/);
	assert.match(js, /from "\.\/agents-count\.js"/);
});

test("Save still submits both forms, and the footer describes Save (no upload control left in Settings)", () => {
	assert.match(js, /\/\*\* @type \{HTMLFormElement\} \*\/ \(document\.getElementById\("wscfgform"\)\)\)\.requestSubmit\(\)/);
	assert.match(js, /\/\*\* @type \{HTMLFormElement\} \*\/ \(document\.getElementById\("wsagentsform"\)\)\)\.requestSubmit\(\)/);
	assert.match(panel, /Save applies the settings and AGENTS\.md above\./);
	assert.doesNotMatch(panel, /Uploads start as soon as you choose a file/, "stale upload footer copy removed with the section");
});

test("the section headings are labelled by their sections for screen readers", () => {
	for (const h of ["wsmodel-h", "wsaccess-h", "wsrules-h", "wsrename-h", "wsdelete-h"]) {
		assert.match(panel, new RegExp(`aria-labelledby="${h}"`), `section labelled by ${h}`);
		assert.match(panel, new RegExp(`id="${h}"`), `#${h} exists`);
	}
});
