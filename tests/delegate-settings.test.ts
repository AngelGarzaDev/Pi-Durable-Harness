// Delegates on by default (owner 2026-12-11): a chat with no "delegates" entry is on,
// mirroring BillionContextSettings; only an explicit { on: false } turns a chat off.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DelegateSettings } from "../src/extensions/delegate/settings.ts";
import { closeSharedChatStateBackend } from "../src/chats/chat-state-shared.ts";

test("delegates are on for every chat by default (no entry = on)", () => {
	const d = new DelegateSettings(mkdtempSync(join(tmpdir(), "delegates-")));
	assert.equal(d.isOn(1), true);
	assert.equal(d.isOn(999), true);
});

test("a chat can turn delegates off and on again; other chats are unaffected", () => {
	const dir = mkdtempSync(join(tmpdir(), "delegates-"));
	const d = new DelegateSettings(dir);
	assert.equal(d.update(7, false), false);
	assert.equal(d.isOn(7), false);
	assert.equal(d.isOn(8), true, "an unmentioned chat keeps the on-by-default");
	d.update(7, true);
	assert.equal(d.isOn(7), true);
	// The explicit choice persists across a fresh read of settings.json.
	assert.equal(new DelegateSettings(dir).isOn(7), true);
});

test("an explicit off saved before this change stays off after reload", () => {
	const dir = mkdtempSync(join(tmpdir(), "delegates-"));
	writeFileSync(join(dir, "settings.json"), JSON.stringify({ delegates: { "3": { on: false }, "4": { on: true } } }));
	const d = new DelegateSettings(dir);
	assert.equal(d.isOn(3), false);
	assert.equal(d.isOn(4), true);
	assert.equal(d.isOn(5), true, "no entry still defaults on");
});

test("the delegates switch keeps other settings.json keys", () => {
	const dir = mkdtempSync(join(tmpdir(), "delegates-"));
	writeFileSync(join(dir, "settings.json"), JSON.stringify({ keepGoing: { "3": { on: true } } }));
	new DelegateSettings(dir).update(3, false);
	const saved = JSON.parse(readFileSync(join(dir, "settings.json"), "utf8"));
	assert.deepEqual(saved.keepGoing, { "3": { on: true } });
	// B3a flip: delegates persist as per-key SQLite backend rows now, not in settings.json, so assert via a reopened backend.
	closeSharedChatStateBackend(dir);
	assert.equal(new DelegateSettings(dir).isOn(3), false, "the delegates entry persisted in the backend");
	closeSharedChatStateBackend(dir);
});

test("delegate budget records round-trip per child and replace at continuation", () => {
	const dir = mkdtempSync(join(tmpdir(), "delegates-"));
	const d = new DelegateSettings(dir);
	assert.equal(d.budgetFor("42"), undefined, "no record before spawn");
	const rec = { parentId: "9", agent: "researcher", startedAt: 1000, deadline: 601000, maxTurns: 50, continuations: 0 };
	d.recordBudget("42", rec);
	assert.deepEqual(d.budgetFor("42"), rec);
	assert.equal(d.budgetFor("43"), undefined, "records are per child");
	const chunk = { ...rec, startedAt: 700000, deadline: 1000000, maxTurns: 25, continuations: 1 };
	d.recordBudget("42", chunk);
	assert.deepEqual(new DelegateSettings(dir).budgetFor("42"), chunk, "continuation chunk replaces the spawn record");
	closeSharedChatStateBackend(dir);
});

test("maxRunning reads the global Max subagents setting, defaulting when absent or invalid", () => {
	const dir = mkdtempSync(join(tmpdir(), "delegates-"));
	const d = new DelegateSettings(dir);
	assert.equal(d.maxRunning(), 4, "absent = the default cap");
	writeFileSync(join(dir, "settings.json"), JSON.stringify({ maxSubagents: 2 }));
	assert.equal(d.maxRunning(), 2, "the saved General setting is the cap");
	writeFileSync(join(dir, "settings.json"), JSON.stringify({ maxSubagents: 0 }));
	assert.equal(d.maxRunning(), 4, "an invalid saved value falls back to the default");
	writeFileSync(join(dir, "settings.json"), JSON.stringify({ maxSubagents: 33 }));
	assert.equal(d.maxRunning(), 4, "an over-cap saved value falls back to the default");
});

test("the Chat options Delegates checkbox starts checked and shows on unless explicitly false", () => {
	const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
	assert.ok(html.includes('id="delegates" checked'), "the Delegates checkbox is checked by default in the page");
	assert.ok(html.includes("On by default"), "the tooltip says delegates are on by default");
	const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
	assert.ok(app.includes("delegatesBox.checked = on !== false"), "showDelegates treats only false as off");
	assert.ok(!app.includes("delegatesBox.checked = on === true"), "showDelegates no longer defaults an absent value to off");
});
