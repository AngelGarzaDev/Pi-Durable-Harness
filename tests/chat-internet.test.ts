// Per-chat internet toggle: a chat inherits its folder's internet switch until the person toggles the
// globe in the composer, which stores an explicit override for that chat only (src/chat-internet.ts).
// The effective value feeds the same scopeFor internet flag the folder switch uses, so sandboxed bash
// is the only thing it changes. No network, no runner.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ChatInternetSettings } from "../src/chat-internet.js";
import { scopeFor } from "../src/confine.js";

function withDir(fn: (dir: string) => void) {
	const dir = mkdtempSync(join(tmpdir(), "pdw-chat-internet-"));
	try {
		fn(dir);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

test("no override: the chat inherits its folder's switch (off when the folder has none)", () => {
	withDir((dir) => {
		const s = new ChatInternetSettings(dir);
		assert.equal(s.get(7), null, "no entry means inherit");
		assert.equal(s.effective(7, true), true, "folder on -> on");
		assert.equal(s.effective(7, false), false, "folder off -> off");
		assert.equal(s.effective(7, undefined), false, "no folder setting -> off");
	});
});

test("a toggle stores an explicit override for that chat only, in either direction", () => {
	withDir((dir) => {
		const s = new ChatInternetSettings(dir);
		assert.equal(s.update(7, true), true);
		assert.equal(s.get(7), true);
		assert.equal(s.effective(7, false), true, "explicit on beats a folder that is off");
		assert.equal(s.effective(8, false), false, "other chats still inherit");
		assert.equal(s.update(7, false), false);
		assert.equal(s.effective(7, true), false, "explicit off beats a folder that is on");
		// Persisted in settings.json under chatInternet, beside the other per-chat settings.
		const raw = JSON.parse(readFileSync(join(dir, "settings.json"), "utf8")) as Record<string, unknown>;
		assert.deepEqual(raw.chatInternet, { "7": { on: false } });
	});
});

test("clearing the override returns the chat to inheriting its folder", () => {
	withDir((dir) => {
		const s = new ChatInternetSettings(dir);
		s.update(7, true);
		assert.equal(s.update(7, null), null);
		assert.equal(s.get(7), null);
		assert.equal(s.effective(7, false), false, "inherits the folder again");
		assert.equal(s.effective(7, true), true);
	});
});

test("a malformed stored entry means inherit, not on", () => {
	withDir((dir) => {
		const s = new ChatInternetSettings(dir);
		s.update(7, true);
		// Corrupt the stored entry the way a hand-edited settings.json might.
		const path = join(dir, "settings.json");
		const raw = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
		raw.chatInternet = { "7": { on: "yes" }, "9": true };
		writeFileSync(path, JSON.stringify(raw));
		assert.equal(s.get(7), null, "non-boolean on is no override");
		assert.equal(s.get(9), null, "non-object entry is no override");
		assert.equal(s.effective(7, true), true, "falls back to the folder");
	});
});

test("the effective value drives the runner scope exactly like the folder switch did", () => {
	assert.deepEqual(scopeFor("alpha", false, true), { folder: "alpha", orchestrator: false, internet: true });
	assert.deepEqual(scopeFor("alpha", false, false), { folder: "alpha", orchestrator: false }, "off keeps the previous scope shape");
});

test("wiring: the server scopes by the per-chat effective state and answers the toggle", () => {
	const server = readFileSync(new URL("../src/server.ts", import.meta.url), "utf8");
	assert.match(server, /new ChatInternetSettings\(config\.dataDir\)/, "the store is created before openHarness");
	assert.match(server, /scopeFor\(effectiveFolderOf\(id\), workspaceConfigs\[effectiveFolderOf\(id\)\]\?\.orchestrator, internetFor\(id\)\)/, "the scope closure reads the per-chat effective state");
	assert.match(server, /function internetState\(id: unknown\)/, "internetState is the one effective-state helper");
	assert.match(server, /chatInternet\.get\(Number\(id\)\)/, "internetState reads the chat's override");
	assert.match(server, /workspaceConfigs\[effectiveFolderOf\(id\)\]\?\.internet === true/, "no override means the folder switch");
	assert.equal((server.match(/internet: internetState\(conv\.id\)/g) ?? []).length, 2, "both view sends carry the internet state");
	assert.match(server, /\{ type: "internet"; on\?: boolean \}/, "the WS message type exists");
	assert.match(server, /msg\.type === "internet"/, "the WS handler exists");
	assert.match(server, /chatInternet\.update\(active\.id, msg\.on\)/, "the handler stores the override for the open chat");
	assert.match(server, /Internet switch needs on: true or false\./, "a non-boolean toggle is refused");
});

test("wiring: the globe button sits with attach/mic in the composer and toggles on click", () => {
	const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
	const barTools = html.slice(html.indexOf('class="bar-tools"'), html.indexOf('id="send"'));
	assert.ok(barTools.includes('id="attach"'), "attach (plus) is in the bar tools");
	assert.ok(barTools.includes('id="mic"'), "mic is in the bar tools");
	assert.ok(barTools.includes('id="internet"'), "the internet globe is in the bar tools");
	assert.ok(barTools.indexOf('id="internet"') > barTools.indexOf('id="mic"'), "the globe sits after the mic");
	assert.match(html, /<button type="button" id="internet" class="icon" aria-pressed="false"/, "the globe is a toggle button showing off first");
	assert.match(html, /<circle cx="12" cy="12" r="10"\/><path d="M2 12h20"\/>/, "the globe icon");
	assert.match(html, /#internet\.on \{/, "the on state is styled");

	const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
	assert.match(app, /document\.getElementById\("internet"\)/, "app.js wires the globe");
	assert.match(app, /showInternet\(msg\.internet\)/, "each view refreshes the globe");
	assert.match(app, /msg\.type === "internet"/, "the toggle reply refreshes the globe");
	assert.match(app, /type: "internet", on: !internetOn/, "a click sends the opposite of the effective state");
	assert.match(app, /setAttribute\("aria-pressed", String\(internetOn\)\)/, "aria-pressed follows the state");
	assert.match(app, /from this chat's folder/, "the label says when the state is inherited");
});
