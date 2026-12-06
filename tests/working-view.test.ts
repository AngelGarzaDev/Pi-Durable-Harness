import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { WORKING_FALLBACK, workingText } from "../public/working-view.js";

test("workingText shows a server label and hides when idle", () => {
	assert.equal(workingText("Working… running write"), "Working… running write");
	assert.equal(workingText(null), null);
	assert.equal(workingText(undefined), null);
	assert.equal(workingText(""), null);
	assert.equal(workingText("   "), null);
	assert.equal(workingText(42), null);
	assert.equal(WORKING_FALLBACK, "Working…");
});

test("the page has a working indicator above the composer and app.js drives it from the view", () => {
	const dir = join(import.meta.dirname, "..", "public");
	const html = readFileSync(join(dir, "index.html"), "utf8");
	assert.match(html, /id="working"/);
	assert.match(html, /id="workingtext"/);
	assert.match(html, /role="status"/);
	// The indicator sits between the transcript and the composer, so scrolling the transcript cannot hide it.
	assert.ok(html.indexOf('id="working"') > html.indexOf('id="transcript"'), "indicator after transcript");
	assert.ok(html.indexOf('id="working"') < html.indexOf('id="questions"'), "indicator before the composer area");
	const app = readFileSync(join(dir, "app.js"), "utf8");
	assert.match(app, /working-view\.js/);
	assert.match(app, /showWorking\(msg\.working\)/);
	assert.match(app, /workingText\(label\)/);
});
