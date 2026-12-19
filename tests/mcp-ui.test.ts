// MCP API key field + Test connection button pins (PLAN MK1, agent_a).
// String pins over the public sources via tests/helpers/ui-source.ts: the key
// field is a password input that is only ever cleared (never pre-filled with
// the saved key), the test button is type=button (it must not submit/save),
// and the mcp-test reply is rendered from the request promise only — app.js
// must never mention the "mcp-test" discriminant (protocol F3c exception).
import assert from "node:assert/strict";
import { test } from "node:test";
import { readPublic } from "./helpers/ui-source.js";

const index = readPublic("index.html");
const app = readPublic("app.js");

test("mcp form has a password API key field", () => {
	const tag = index.match(/<input[^>]*id="mcpkey"[^>]*>/)?.[0] ?? "";
	assert.ok(tag, "mcpkey input exists in index.html");
	assert.match(tag, /type="password"/, "mcpkey is a password input");
	assert.match(tag, /autocomplete="off"/, "mcpkey disables autocomplete");
	assert.match(tag, /aria-label="API key"/, "mcpkey is labelled");
});

test("test connection is a non-submit button in the mcp form", () => {
	const tag = index.match(/<button[^>]*id="mcptest"[^>]*>/)?.[0] ?? "";
	assert.ok(tag, "mcptest button exists in index.html");
	assert.match(tag, /type="button"/, "mcptest is type=button so it never submits the form");
	assert.ok(!tag.includes('type="submit"'), "mcptest is not a submit button");
	assert.ok(index.includes("Test connection"), "mcptest is labelled Test connection");
});

test("typed key maps to Bearer for URLs and env.API_KEY for programs", () => {
	assert.ok(app.includes("`Bearer ${key}`"), "URL targets send Authorization: Bearer <key>");
	assert.ok(app.includes("env.API_KEY = key"), "program targets send env.API_KEY");
	assert.ok(app.includes('"mcp.test"'), "the test button sends mcp.test");
	assert.ok(app.includes('"mcp.update"') && app.includes('"mcp.add"'), "save still sends mcp.add/mcp.update");
	assert.ok(app.includes("/^https?:\\/\\//i"), "URL scheme match is case-insensitive (HTTPS:// targets take the Bearer path, reviewer F4)");
});

test("key field is cleared on edit, cancel/reset and after add; saved key never pre-filled", () => {
	// builder read + editMcp clear + the two reset id-arrays (setMcpEditing, add-submit).
	assert.ok((app.match(/"mcpkey"/g) ?? []).length >= 4, "mcpkey is read once and cleared in every reset path");
	assert.match(app, /getElementById\("mcpkey"\)\)\)\.value = ""/, "editMcp clears the key field instead of pre-filling it");
	assert.ok(app.includes("type an API key to replace the saved one"), "edit note explains the blank-keeps-saved rule");
});

test("mcp-test reply has no HANDLERS consumer in app.js (F3c exception)", () => {
	assert.ok(!app.includes('"mcp-test"'), 'app.js never matches on the "mcp-test" discriminant; the Test button renders from its promise');
});
