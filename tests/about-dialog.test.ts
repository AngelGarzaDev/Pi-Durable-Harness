// About dialog: the attributions live in the About dialog, opened from the top bar, and not on the main page.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");

// The text inside the About dialog, from its opening tag to its closing tag.
const aboutMatch = html.match(/<dialog id="aboutdlg"[\s\S]*?<\/dialog>/);
const about = aboutMatch ? aboutMatch[0] : "";

test("the top bar has an About button wired to the About dialog", () => {
	assert.ok(html.includes('id="aboutbtn"'), "About button exists");
	assert.ok(app.includes('getElementById("aboutbtn").onclick'), "About button opens the dialog");
	assert.ok(app.includes('getElementById("aboutdlg")'), "app.js finds the About dialog");
	assert.ok(app.includes('getElementById("aboutclose").onclick'), "Close button closes it");
});

test("the About dialog exists and names the app", () => {
	assert.ok(about.length > 0, "dialog id=aboutdlg exists");
	assert.match(about, /About Pi Durable/);
});

test("the About dialog carries every code attribution", () => {
	// billion-context: MIT, author, link and licence file.
	assert.match(about, /billion-context<\/strong> by ranxianglei, MIT License/);
	assert.ok(about.includes('href="https://github.com/ranxianglei/billion-context"'));
	assert.ok(about.includes("THIRD_PARTY/billion-context-LICENSE"));
	// marked: vendored version, MIT.
	assert.match(about, /marked<\/strong> 18\.2\.1 by MarkedJS/);
	assert.ok(about.includes('href="https://github.com/markedjs/marked"'));
	// DOMPurify: vendored version, Apache-2.0 / MPL-2.0, licence file.
	assert.match(about, /DOMPurify<\/strong> 3\.5\.0 by Cure53/);
	assert.match(about, /Apache License 2\.0 or Mozilla Public License 2\.0/);
	assert.ok(about.includes("public/vendor/LICENSE-dompurify.txt"));
});

test("the vendored libraries match the versions the About dialog names", () => {
	const marked = readFileSync(new URL("../public/vendor/marked.esm.js", import.meta.url), "utf8");
	const purify = readFileSync(new URL("../public/vendor/purify.es.mjs", import.meta.url), "utf8");
	assert.ok(marked.includes("marked v18.2.1"), "vendored marked is 18.2.1");
	assert.ok(purify.includes("DOMPurify 3.5.0"), "vendored DOMPurify is 3.5.0");
});

test("the credit line is no longer on the main page", () => {
	const outsideAbout = html.replace(aboutMatch ? aboutMatch[0] : "", "");
	assert.ok(!outsideAbout.includes('id="bccredit"'), "old credit paragraph removed");
	assert.ok(!outsideAbout.includes("Built on <a href"), "no credit line outside the About dialog");
});
