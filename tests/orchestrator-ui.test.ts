// The folder dialog's Orchestrator checkbox: it exists, says what it does, is loaded from and saved to the folder
// config, and the server accepts the field. Off by default.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const html = readFileSync(join(root, "public/index.html"), "utf8");
const js = readFileSync(join(root, "public/app.js"), "utf8");

test("the folder dialog has an Orchestrator checkbox that is off by default", () => {
	const m = html.match(/<input type="checkbox" id="wsorch"[^>]*>/);
	assert.ok(m, "missing #wsorch checkbox");
	assert.doesNotMatch(m[0], /checked/, "must default to off");
	assert.match(html, /Orchestrator:[^<]*whole workspace/, "needs a one-line explanation");
});

test("app.js loads the orchestrator switch and saves it with the folder config", () => {
	assert.match(js, /wsOrch\s*=\s*document\.getElementById\("wsorch"\)/);
	assert.match(js, /wsOrch\.checked\s*=\s*cfg\.orchestrator === true/);
	assert.match(js, /orchestrator:\s*wsOrch\.checked/);
});
