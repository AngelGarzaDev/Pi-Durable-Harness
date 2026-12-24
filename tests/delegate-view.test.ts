// Subagent visibility: pure browser helpers for the delegate transcript rows and the
// running-subagents strip (public/views/delegate-view.js), plus statics tying them to app.js,
// index.html and the server's PUBLIC_FILES / view payload.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { delegateCallInfo, delegateResultInfo, delegateCallLabel, delegateResultLabel, runningSubagentText, openSubagentMessage, cancelSubagentMessage, subagentCountsText, delegateReportInfo, delegateReportLabel, SUBAGENT_TASK_PREVIEW_MAX, SUBAGENT_ICON } from "../public/views/delegate-view.js";

test("delegateCallInfo reads object and JSON-string arguments, rejects anything else", () => {
	assert.deepEqual(delegateCallInfo({ agent: "researcher", task: "find the bug" }), { agent: "researcher", task: "find the bug" });
	assert.deepEqual(delegateCallInfo(JSON.stringify({ agent: "oracle", task: "advise me" })), { agent: "oracle", task: "advise me" });
	assert.deepEqual(delegateCallInfo({ task: "task only" }), { task: "task only" });
	assert.deepEqual(delegateCallInfo({ agent: "planner" }), { agent: "planner" });
	assert.equal(delegateCallInfo("{not json"), null);
	assert.equal(delegateCallInfo({}), null);
	assert.equal(delegateCallInfo({ agent: 42, task: null }), null);
	assert.equal(delegateCallInfo(null), null);
	assert.equal(delegateCallInfo(undefined), null);
	assert.equal(delegateCallInfo(["researcher"]), null);
	assert.equal(delegateCallInfo("42"), null);
});

test("delegateReportInfo reads reporter entry data (primary path)", () => {
	const done = { kind: "pi.user", data: { whenBusy: "steer", delegateReport: { agent: "researcher", status: "done", runId: "run-t1", conversationId: 9 } } };
	assert.deepEqual(delegateReportInfo(done, "ignored text"), { agent: "researcher", status: "done", runId: "run-t1", conversationId: 9, label: "Subagent researcher finished" });
	const timedOut = { data: { delegateReport: { agent: "oracle", status: "timeout", runId: "run-x" } } };
	assert.deepEqual(delegateReportInfo(timedOut, ""), { agent: "oracle", status: "timeout", runId: "run-x", conversationId: null, label: "Subagent oracle timeout" });
	const strId = { data: { delegateReport: { agent: "planner", status: "cancelled", runId: "r", conversationId: "12" } } };
	assert.equal(delegateReportInfo(strId, "")?.conversationId, 12);
	assert.equal(delegateReportLabel(null), "Subagent subagent finished");
	assert.equal(delegateReportLabel({ agent: "oracle", status: "done" }), "Subagent oracle finished");
});

test("delegateReportInfo falls back to the anchored report prefix for older entries", () => {
	const done = delegateReportInfo({ data: { whenBusy: "steer" } }, "[Background subagent researcher finished] Run run-t1, child chat 9.\n\nBG-CHILD-ANSWER");
	assert.deepEqual(done, { agent: "researcher", status: "finished", runId: "run-t1", conversationId: 9, label: "Subagent researcher finished" });
	assert.equal(delegateReportInfo(null, "[Background subagent oracle timeout] Run run-x. timed out")?.label, "Subagent oracle timeout");
	assert.equal(delegateReportInfo(null, "[Background subagent oracle timeout] Run run-x. timed out\n\nsee child chat 5")?.conversationId, null, "a child chat id in the answer body is not the report's child");
	assert.equal(delegateReportInfo(null, "please read [Background subagent researcher finished] Run x"), null, "unanchored mention is not a report");
	assert.equal(delegateReportInfo(null, "a normal user message"), null);
	assert.equal(delegateReportInfo({ data: { delegateReport: { runId: "only" } } }, "no prefix"), null, "data without agent/status is not a report");
	assert.equal(delegateReportInfo({ data: { delegateReport: "nope" } }, "no prefix"), null);
});

test("delivered delegate reports render as a subagent row (expanded by default in Everything, OPEN-1), not a user box; queued text clamps to one line", () => {
	const root = join(import.meta.dirname, "..");
	const app = readFileSync(join(root, "public", "app.js"), "utf8");
	assert.match(app, /delegateReportInfo\(entry, rawUserText\)/, "items() detects reports server-side-tagged first");
	assert.match(app, /kind: "subagent", report/, "report items carry the subagent kind (gutter icon), never you");
	assert.match(app, /subagent-report-row/, "builder renders the report row (OPEN-1 flip: expanded by default in Everything, was closed)");
	assert.match(app, /subagent-report-body/, "full report text stays in the expandable body");
	assert.match(app, /body\.classList\.toggle\("queued-expanded"\)/, "queued card click expands the clamped line");
	const css = readFileSync(join(root, "public", "app.css"), "utf8");
	assert.match(css, /\.subagent-report-badge \{[^}]*color: var\(--k-subagent\)/, "summary tinted by the subagent kind token");
	assert.match(css, /\.queued-text \{ white-space: nowrap;/, "queued text is one line by default");
	assert.match(css, /\.queued-text\.queued-expanded \{ white-space: pre-wrap;/, "expanded queued text wraps");
	assert.match(css, /\.kind-subagent,[^}]*display: grid; grid-template-columns: 36px minmax\(0, 1fr\);/, "report rows sit in the kind gutter");
	assert.match(css, /\.entry > \.user\.kind-subagent \.kind-body \{ background: transparent; \}/, "report rows are not user bubbles despite cls user");
	assert.match(css, /show-problems \.kind-subagent\[data-report-status="done"\]/, "finished reports stay out of Problems");
	assert.match(css, /show-problems \.kind-subagent\[data-report-status="finished"\]/, "legacy finished reports stay out of Problems");
	assert.match(app, /data-report-status/, "builder stamps the report status for the filter");
	assert.match(app, /body\.tabIndex = 0/, "queued expand is keyboard-focusable");
	assert.match(app, /aria-expanded/, "queued expand announces its state");
	assert.match(app, /expandedQueuedTexts/, "queued expansion survives re-renders");
});

test("delegateResultInfo normalises details, numeric-string ids, and defaults the status", () => {
	assert.deepEqual(delegateResultInfo({ agent: "researcher", status: "done", conversationId: 17 }, false, "answer"), { agent: "researcher", status: "done", conversationId: 17 });
	assert.deepEqual(delegateResultInfo({ agent: "oracle", status: "timeout", conversationId: "23" }, true, "timed out"), { agent: "oracle", status: "timeout", conversationId: 23 });
	assert.deepEqual(delegateResultInfo({ conversationId: 9 }, true, "boom"), { agent: null, status: "error", conversationId: 9 });
	assert.deepEqual(delegateResultInfo({ agent: "planner" }, false, "plan"), { agent: "planner", status: "done", conversationId: null });
	assert.deepEqual(delegateResultInfo(undefined, false, "plain answer"), null, "no details and no child pointer: not a labelled subagent result");
	assert.deepEqual(delegateResultInfo(null, true, "Unknown delegate role \"worker\". Valid roles: reviewer, researcher, planner, oracle."), null);
});

test("delegateResultInfo falls back to the older 'child chat N' text pointer", () => {
	assert.deepEqual(
		delegateResultInfo(undefined, true, "Delegate reviewer did not answer (status aborted). Its transcript is child chat 41."),
		{ agent: null, status: "error", conversationId: 41 },
	);
	assert.deepEqual(
		delegateResultInfo({ agent: "researcher", status: "done", conversationId: 5 }, false, "see child chat 99"),
		{ agent: "researcher", status: "done", conversationId: 5 },
		"explicit details win over the text fallback",
	);
});

test("delegate labels name the role and the outcome", () => {
	assert.equal(delegateCallLabel({ agent: "researcher", task: "x" }), "call delegate · researcher");
	assert.equal(delegateCallLabel({ task: "x" }), "call delegate");
	assert.equal(delegateCallLabel(null), "call delegate");
	assert.equal(delegateCallLabel({ agent: "researcher", task: "x", background: true }), "call delegate · researcher (background)");
	assert.deepEqual(delegateCallInfo({ agent: "oracle", task: "x", background: true }), { agent: "oracle", task: "x", background: true });
	assert.equal(delegateResultLabel({ agent: "researcher", status: "running", conversationId: null }), "result delegate · researcher … running");
	assert.equal(delegateResultLabel({ agent: "researcher", status: "done", conversationId: 1 }), "result delegate · researcher ✓");
	assert.equal(delegateResultLabel({ agent: "oracle", status: "timeout", conversationId: 1 }), "result delegate · oracle ✗ timeout");
	assert.equal(delegateResultLabel({ agent: null, status: "error", conversationId: 1 }), "result delegate ✗");
	assert.equal(delegateResultLabel(null), "result delegate");
});

test("runningSubagentText shows role and capped one-line task, tolerating odd shapes", () => {
	assert.equal(runningSubagentText({ agent: "researcher", task: "investigate X" }), "researcher · running — investigate X");
	assert.equal(runningSubagentText({ agent: "oracle", task: "first line\nsecond line" }), "oracle · running — first line");
	assert.equal(runningSubagentText({ agent: "planner", task: "" }), "planner · running");
	assert.equal(runningSubagentText({}), "subagent · running");
	assert.equal(runningSubagentText(null), "subagent · running");
	const long = "x".repeat(SUBAGENT_TASK_PREVIEW_MAX + 50);
	const text = runningSubagentText({ agent: "researcher", task: long });
	assert.ok(text.length <= `researcher · running — `.length + SUBAGENT_TASK_PREVIEW_MAX, "task preview is capped");
	assert.ok(text.endsWith("…"));
});

// The subagent indent icon must differ from the sidebar fork/branch prefix (↳ in app.js
// renderChats): a double chevron, not the bent branch arrow (owner request 2026-12-11).
test("SUBAGENT_ICON is a double chevron, distinct from the fork ↳ prefix", () => {
	assert.equal(SUBAGENT_ICON, "»");
	assert.notEqual(SUBAGENT_ICON, "↳");
});

test("openSubagentMessage builds the WS open only for a real conversation id", () => {
	assert.deepEqual(openSubagentMessage(17), { type: "chat.open", conversationId: 17 });
	assert.deepEqual(openSubagentMessage("17"), { type: "chat.open", conversationId: 17 });
	assert.equal(openSubagentMessage(null), null);
	assert.equal(openSubagentMessage(undefined), null);
	assert.equal(openSubagentMessage(0), null);
	assert.equal(openSubagentMessage(-2), null);
	assert.equal(openSubagentMessage(1.5), null);
	assert.equal(openSubagentMessage("chat-17"), null);
	assert.equal(openSubagentMessage(""), null);
});

test("Card 4F: cancelSubagentMessage builds the WS delegate-cancel only for a real conversation id", () => {
	assert.deepEqual(cancelSubagentMessage(17), { type: "delegate.cancel", conversationId: 17 });
	assert.deepEqual(cancelSubagentMessage("17"), { type: "delegate.cancel", conversationId: 17 });
	assert.equal(cancelSubagentMessage(0), null);
	assert.equal(cancelSubagentMessage(-1), null);
	assert.equal(cancelSubagentMessage(1.5), null);
	assert.equal(cancelSubagentMessage("chat-17"), null);
	assert.equal(cancelSubagentMessage(null), null);
	assert.equal(cancelSubagentMessage(undefined), null);
});

test("Card 4F: subagentCountsText renders valid counts and rejects anything else", () => {
	assert.equal(subagentCountsText({ running: 1, max: 3 }), "1 of 3 subagents running");
	assert.equal(subagentCountsText({ running: 0, max: 0 }), "0 of 0 subagents running");
	assert.equal(subagentCountsText(null), null);
	assert.equal(subagentCountsText(undefined), null);
	assert.equal(subagentCountsText({ running: -1, max: 3 }), null);
	assert.equal(subagentCountsText({ running: 1.5, max: 3 }), null);
	assert.equal(subagentCountsText({ running: 1 }), null);
	assert.equal(subagentCountsText({ running: "1", max: 3 }), null);
});

test("Card 4F: the Cancel button and delegateCounts are wired end to end (statics)", () => {
	const root = join(import.meta.dirname, "..");
	const app = readFileSync(join(root, "public", "app.js"), "utf8");
	assert.match(app, /cancelSubagentMessage\(s\.conversationId\)/, "strip rows build their cancel message from the child id");
	assert.match(app, /renderSubagents\(msg\.subagents \?\? \[\], msg\.delegateCounts\)/, "the view handler passes delegateCounts to the strip");
	assert.match(app, /subagentCountsText\(counts\)/, "the counts line uses the pure helper");
	const server = readFileSync(join(root, "src", "server.ts"), "utf8");
	const handlersInteractions = readFileSync(join(root, "src", "ws", "handlers-interactions.ts"), "utf8");
	// F1 flip: union-carries pins read shared/protocol.ts; handler pins below stay on src/server.ts.
	// PR2-5 flip: the delegate-cancel handler moved to src/ws/handlers-interactions.ts.
	const protocol = readFileSync(join(root, "shared", "protocol.ts"), "utf8");
	assert.match(protocol, /type: "delegate\.cancel"/, "the WS union carries delegate-cancel");
	assert.match(server, /delegateCounts: delegateCounts\(\)/, "every view payload carries delegateCounts");
	assert.match(handlersInteractions, /DelegateCancelledSignal, foregroundCancelKey\(row\.taskId\)/, "foreground rows are signalled on their tool task");
});

test("subagent visibility is wired end to end (statics)", () => {
	const root = join(import.meta.dirname, "..");
	const app = readFileSync(join(root, "public", "app.js"), "utf8");
	// PR7-2 flip (same-strength): view modules moved to public/views/; app.js spec is ./views/<name>.js.
	assert.match(app, /views\/delegate-view\.js/, "app.js imports the helper module");
	assert.match(app, /delegateCallInfo\(b\.arguments\)/, "delegate call rows read their arguments via the helper");
	assert.match(app, /delegateResultInfo\(msg\.details, msg\.isError, text\)/, "delegate result rows read msg.details via the helper");
	assert.match(app, /Open subagent/, "rows and lines offer Open subagent");
	assert.match(app, /openSubagentMessage\(it\.delegate\.conversationId\)/, "the transcript row builds its open message from the result details");
	assert.match(app, /renderSubagents\(msg\.subagents/, "the view handler feeds msg.subagents into the strip");
	assert.match(app, /runningSubagentText\(s\)/, "strip lines are rendered by the pure helper");
	assert.match(app, /line\.className = "subagent-line"/, "a running subagent renders as an indented line, not a card");
	assert.match(app, /icon\.textContent = SUBAGENT_ICON/, "the line carries the SUBAGENT_ICON indent icon");
	assert.match(app, /icon\.setAttribute\("aria-hidden", "true"\)/, "the indent icon span is aria-hidden");
	assert.doesNotMatch(app, /subagent-card/, "no boxed subagent card remains in app.js");
	const html = readFileSync(join(root, "public", "index.html"), "utf8");
	const css = readFileSync(join(root, "public", "app.css"), "utf8");
	assert.match(html, /id="subagents"/, "the running-subagents container exists above the composer");
	assert.match(css, /\.subagent-line \{[^}]*padding-left: 1\.5rem/, "subagent lines are indented like sidebar fork rows (.chat.child)");
	assert.match(css, /\.subagent-icon \{ flex: 0 0 auto; \}/, "subagent icon CSS exists");
	assert.doesNotMatch(css, /\.subagent-card/, "the old boxed-card CSS is gone");
	assert.match(css, /\.tool-open-sub/, "transcript Open-button CSS exists");
	const server = readFileSync(join(root, "src", "server.ts"), "utf8");
	assert.match(server, /subagents: runningSubagents\(/, "the server sends running subagents on every view");
	// PR7-1 flip: PUBLIC_FILES is built from disk at startup; served-ness is pinned behaviourally in tests/static-files.test.ts (same-strength central coverage).
});

test("delegate and delegate_wait results collapse to a single line by default (statics)", () => {
	const root = join(import.meta.dirname, "..");
	const app = readFileSync(join(root, "public", "app.js"), "utf8");
	const lines = app.split("\n");
	const dinfoLine = lines.find((l) => l.includes("delegateResultLabel(dinfo)"));
	assert.ok(dinfoLine?.includes('sum: ""'), "labelled delegate results carry an empty summary: one line by default, answer only in the expandable body");
	const genericLine = lines.find((l) => l.includes("result ${msg.toolName"));
	assert.ok(genericLine?.includes('msg.toolName === "delegate"') && genericLine.includes('msg.toolName === "delegate_wait"') && genericLine.includes('"" : undefined'), "details-less delegate and delegate_wait results (generic row) carry an empty summary too; other tools keep their text preview");
	assert.ok(app.includes('step.result.tool !== "delegate"') && app.includes('step.result.tool !== "delegate_wait"'), "expanded-run error tails skip delegate and delegate_wait results: no multi-line subagent response outside the row body");
});

test("PR3-1: subagent Open/Cancel buttons use the shared btn parts (statics)", () => {
	const root = join(import.meta.dirname, "..");
	const app = readFileSync(join(root, "public", "app.js"), "utf8");
	const strip = app.slice(app.indexOf("function renderSubagents("), app.indexOf("function renderQueued("));
	assert.ok(strip.includes('open.className = "btn-ghost btn-sm"'), "Open carries btn-ghost btn-sm (legacy subagent-open dropped)");
	assert.ok(strip.includes('cancel.className = "btn btn-sm btn-danger"'), "Cancel carries btn btn-sm btn-danger");
	assert.ok(app.includes('openBtn.className = "btn btn-sm btn-ghost tool-open-sub"'), "PR8-2: transcript Open carries btn btn-sm btn-ghost and keeps tool-open-sub");
});
