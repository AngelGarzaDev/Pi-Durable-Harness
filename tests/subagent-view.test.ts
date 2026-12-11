// Subagent visibility (public/subagent-view.js): the pure labelling helpers plus the wiring that
// renders them — delegate rows in the parent transcript, the running-subagents strip, and the
// banner inside a child chat. Static wiring asserts follow the other *-view tests.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
// @ts-expect-error browser module, plain JS
import {
	SUBAGENT_TOOL_NAME,
	oneLine,
	subagentRole,
	subagentChildId,
	delegateCallInfo,
	delegateResultInfo,
	subagentCallBadge,
	subagentResultBadge,
	runningSubagentLine,
	subagentBannerText,
} from "../public/subagent-view.js";

const root = join(import.meta.dirname, "..");
const appJs = readFileSync(join(root, "public/app.js"), "utf8");
const html = readFileSync(join(root, "public/index.html"), "utf8");
const server = readFileSync(join(root, "src/server.ts"), "utf8");

test("subagent-view: oneLine collapses whitespace and truncates with an ellipsis", () => {
	assert.equal(oneLine("  a\n \t b  c "), "a b c");
	assert.equal(oneLine(""), "");
	assert.equal(oneLine(null), "");
	assert.equal(oneLine("abcdefghij", 5), "abcd…");
	assert.equal(oneLine("short", 5), "short");
});

test("subagent-view: roles and child ids are sanitised", () => {
	assert.equal(subagentRole("researcher"), "researcher");
	assert.equal(subagentRole("worker"), null);
	assert.equal(subagentRole(42), null);
	assert.equal(subagentChildId(42), "42");
	assert.equal(subagentChildId("42"), "42");
	assert.equal(subagentChildId("chat-42"), null);
	assert.equal(subagentChildId("x".repeat(21)), null);
	assert.equal(subagentChildId(null), null);
});

test("subagent-view: delegate call info is role + one-line task, odd shapes are nulls", () => {
	assert.deepEqual(delegateCallInfo({ agent: "planner", task: "plan\nthe thing" }), { role: "planner", taskLine: "plan the thing" });
	assert.deepEqual(delegateCallInfo({ agent: "nope", task: "x" }), { role: null, taskLine: "x" });
	assert.deepEqual(delegateCallInfo(null), { role: null, taskLine: "" });
	assert.deepEqual(delegateCallInfo("delegate"), { role: null, taskLine: "" });
});

test("subagent-view: delegate result info reads role/status/child id from details", () => {
	assert.deepEqual(delegateResultInfo({ agent: "oracle", status: "done", conversationId: 7 }), { role: "oracle", status: "done", childId: "7" });
	assert.deepEqual(delegateResultInfo({ agent: "oracle", status: "Timeout Now!", conversationId: "7" }), { role: "oracle", status: null, childId: "7" });
	assert.deepEqual(delegateResultInfo(undefined), { role: null, status: null, childId: null });
	assert.deepEqual(delegateResultInfo("done"), { role: null, status: null, childId: null });
});

test("subagent-view: badges spell out SUBAGENT with role, status and child chat", () => {
	assert.equal(SUBAGENT_TOOL_NAME, "delegate");
	assert.equal(subagentCallBadge({ role: "reviewer", taskLine: "x" }), "SUBAGENT · reviewer");
	assert.equal(subagentCallBadge({ role: null, taskLine: "x" }), "SUBAGENT");
	assert.equal(subagentResultBadge({ role: "researcher", status: "done", childId: "42" }), "SUBAGENT · researcher · done · chat 42");
	assert.equal(subagentResultBadge({ role: null, status: "timeout", childId: null }), "SUBAGENT · timeout");
});

test("subagent-view: running line and child banner say whose work it is", () => {
	assert.equal(runningSubagentLine({ role: "planner", task: "plan\nit", childId: "3" }), "subagent (planner) running — plan it");
	assert.equal(runningSubagentLine({ role: null, task: null, childId: null }), "subagent running");
	assert.match(subagentBannerText({ role: "reviewer" }), /^This is a subagent chat \(reviewer\)/);
	assert.match(subagentBannerText({ role: null }), /^This is a subagent chat —/);
	assert.match(subagentBannerText(null), /not the parent chat itself/);
});

test("wiring: delegate transcript rows are labelled subagent rows with an open-child button", () => {
	assert.match(appJs, /from "\.\/subagent-view\.js"/);
	assert.match(appJs, /b\.name === SUBAGENT_TOOL_NAME/, "delegate calls get their own row branch");
	assert.match(appJs, /label: "subagent call"/);
	assert.match(appJs, /label: `subagent result/);
	assert.match(appJs, /tool-subagent/, "delegate rows carry the subagent class");
	assert.match(appJs, /badge: subagentCallBadge\(info\)/);
	assert.match(appJs, /badge: subagentResultBadge\(info\)/);
	assert.match(appJs, /Open subagent chat/);
	assert.doesNotMatch(appJs, /biomeFixme/, "no placeholder left in the row code");
});

test("wiring: running strip and child banner are rendered from server messages", () => {
	assert.match(appJs, /renderRunningSubagents\(msg\.subagents \?\? \[\]\)/, "view handler renders the server's running list");
	assert.match(appJs, /"SUBAGENT RUNNING"/);
	assert.match(appJs, /showSubagentBanner\(openSubagent\)/, "open handler shows the child banner");
	assert.match(appJs, /label: openSubagent \? "subagent" : "claude"/, "assistant rows in a child chat are labelled as the subagent's");
	assert.match(html, /id="subagents" hidden/);
	assert.match(html, /id="subagentbanner" class="subagent-banner" hidden/);
	assert.match(html, /\.tool-subagent-badge \{/, "badge CSS exists");
	assert.match(html, /details\.tool\.tool-subagent \{/, "subagent row tint CSS exists");
});

test("wiring: the server sends subagents on views and subagent info on open, and serves the module", () => {
	assert.match(server, /"subagent-view\.js"/, "subagent-view.js is in PUBLIC_FILES so the browser import does not 404");
	assert.match(server, /subagents: runningSubagents\(call\.value\.docs\)/);
	assert.match(server, /subagents: runningSubagents\(watch\.value\.docs\)/);
	assert.match(server, /delegateRoleFromInstructions\(agent\.instructions\)/, "child role is derived from its instructions on open");
	assert.match(server, /record\?\.owner \? \{ role:/, "only task-owned chats are labelled subagent");
});
