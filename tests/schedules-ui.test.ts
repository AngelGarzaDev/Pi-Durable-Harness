// Schedules UI: popover markup, kinds, and client wiring.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const html = readFileSync(join(root, "public/index.html"), "utf8");
const js = readFileSync(join(root, "public/app.js"), "utf8");

test("the schedules section is in the Chat options popover", () => {
	assert.match(html, /<details id="chatsettings">[\s\S]*?<div class="opts">/);
	const popover = html.slice(html.indexOf('<details id="chatsettings">'), html.indexOf("</details>", html.indexOf('<details id="chatsettings">')));
	for (const id of ["schedform", "schedtext", "schedkind", "schedminutes", "schedtime", "schedtz", "schedmsg", "schedlist"]) {
		assert.ok(popover.includes(`id="${id}"`), `missing #${id} in popover`);
	}
	assert.equal((html.match(/id="schedform"/g) ?? []).length, 1, "exactly one schedform");
	assert.match(popover, /<option value="every">/);
	assert.match(popover, /<option value="daily">/);
	assert.match(popover, /<option value="weekly">/);
});

test("the client sends schedule-add with built timing and renders the broadcast list", () => {
	assert.match(js, /msg\.type === "schedules"/);
	assert.match(js, /showSchedules\(msg\.schedules\)/);
	assert.match(js, /type: "schedule-add", content, timing, chatId: openId/);
	assert.match(js, /"schedule-toggle"/);
	assert.match(js, /"schedule-run"/);
	assert.match(js, /"schedule-delete"/);
	assert.match(js, /schedKindRows\(\)/);
});
