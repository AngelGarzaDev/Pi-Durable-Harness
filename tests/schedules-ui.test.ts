// Schedules UI: chat panel markup, kinds, and client wiring.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const html = readFileSync(join(root, "public/index.html"), "utf8");
const js = readFileSync(join(root, "public/app.js"), "utf8");

test("the schedules section is in the chat panel's Schedules tab", () => {
	assert.match(html, /<aside id="chatpanel"[\s\S]*?<section data-chatpanel="schedules"/);
	const panel = html.slice(html.indexOf('<aside id="chatpanel"'), html.indexOf("</aside>", html.indexOf('<aside id="chatpanel"')));
	for (const id of ["schedform", "schedtext", "schedkind", "schedminutes", "schedtime", "schedtz", "schedmsg", "schedlist"]) {
		assert.ok(panel.includes(`id="${id}"`), `missing #${id} in panel`);
	}
	assert.equal((html.match(/id="schedform"/g) ?? []).length, 1, "exactly one schedform");
	assert.match(panel, /<option value="every">/);
	assert.match(panel, /<option value="daily">/);
	assert.match(panel, /<option value="weekly">/);
});

test("the client sends schedule-add with built timing and renders the broadcast list", () => {
	assert.match(js, /"schedules": onSchedulesMessage/); // PR7-5 flip (same-strength): HANDLERS key, not a msg.type === arm
	assert.match(js, /showSchedules\(msg\.schedules\)/);
	assert.match(js, /type: "schedule\.add", content, timing, chatId: appState.openId/);
	assert.match(js, /"schedule\.toggle"/);
	assert.match(js, /"schedule\.run"/);
	assert.match(js, /"schedule\.delete"/);
	assert.match(js, /schedKindRows\(\)/);
});

test("PR8-2: schedule row buttons carry btn classes, Delete is danger", () => {
	assert.ok(js.includes('b.className = label === "Delete" ? "btn btn-sm btn-danger" : "btn btn-sm"'), "mk() gives Delete btn-danger and Pause/Resume + Run now plain btn btn-sm");
});
