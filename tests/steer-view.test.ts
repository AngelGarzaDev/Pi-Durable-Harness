// SQ3: pure browser helpers for the queued-message cards, plus statics tying the pieces together
// (the render path, the container, and the server's PUBLIC_FILES allow-list).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { queuedLabel, queuedPreview, queuedCards, QUEUED_PREVIEW_MAX, QUEUED_STEER_LABEL, QUEUED_FOLLOWUP_LABEL } from "../public/steer-view.js";

test("queuedLabel distinguishes steer from followUp and rejects unknown kinds", () => {
	assert.equal(queuedLabel("steer"), QUEUED_STEER_LABEL);
	assert.equal(QUEUED_STEER_LABEL, "Queued — will join after the current step");
	assert.equal(queuedLabel("followUp"), QUEUED_FOLLOWUP_LABEL);
	assert.equal(QUEUED_FOLLOWUP_LABEL, "Queued — will run after the current answer");
	assert.equal(queuedLabel("write"), null);
	assert.equal(queuedLabel("STEER"), null);
	assert.equal(queuedLabel(undefined), null);
	assert.equal(queuedLabel(42), null);
});

test("queuedPreview truncates long text and rejects empty/non-string text", () => {
	assert.equal(queuedPreview("short"), "short");
	const long = "x".repeat(QUEUED_PREVIEW_MAX + 50);
	const preview = queuedPreview(long);
	assert.equal(preview.length, QUEUED_PREVIEW_MAX);
	assert.ok(preview.endsWith("…"));
	assert.equal(queuedPreview(""), null);
	assert.equal(queuedPreview(42), null);
	assert.equal(queuedPreview(undefined), null);
	// Text is data, never HTML: markup survives verbatim to be set via textContent by the caller.
	assert.equal(queuedPreview("<b>hi</b>"), "<b>hi</b>");
});

test("queuedCards normalises server items and drops odd shapes, preserving order", () => {
	assert.deepEqual(queuedCards(null), []);
	assert.deepEqual(queuedCards(undefined), []);
	assert.deepEqual(queuedCards("nope"), []);
	assert.deepEqual(
		queuedCards([
			{ kind: "steer", text: "Also mention the weather" },
			null,
			"junk",
			{ kind: "write", text: "display only" },
			{ kind: "followUp", text: 42 },
			{ kind: "followUp", text: "" },
			{ kind: "followUp", text: "And mention stairs" },
		]),
		[
			{ label: QUEUED_STEER_LABEL, text: "Also mention the weather", kind: "steer" },
			{ label: QUEUED_FOLLOWUP_LABEL, text: "And mention stairs", kind: "followUp" },
		],
	);
});

test("the queued card is rendered from msg.queued, has a container + CSS, and is served (SQ3 statics)", () => {
	const root = join(import.meta.dirname, "..");
	const app = readFileSync(join(root, "public", "app.js"), "utf8");
	assert.match(app, /queuedCards\(queued\)/, "renderQueued uses the pure helper");
	assert.match(app, /msg\.queued/, "the view handler feeds msg.queued into the card");
	assert.match(app, /queued-card/, "cards use the queued-card class");
	assert.match(app, /steer-view\.js/, "app.js imports the helper module");
	const html = readFileSync(join(root, "public", "index.html"), "utf8");
	assert.match(html, /id="queued"/, "the queued container exists above the composer");
	assert.match(html, /\.queued-card/, "queued card CSS exists");
	const server = readFileSync(join(root, "src", "server.ts"), "utf8");
	assert.match(server, /queued: queuedMessages\(/, "the server sends server-derived queued items on view");
	assert.match(server, /"steer-view\.js"/, "steer-view.js is in PUBLIC_FILES so the browser import does not 404");
});
