// Message view (Card 3): deduped auto-hide durations for the above-composer notice bar.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { MESSAGE_MS, forgetDismissedFor, messageDuration, noticeKey, noticeAction } from "../public/views/message-view.js";

const root = join(import.meta.dirname, "..");
const messageViewJs = readFileSync(join(root, "public/views/message-view.js"), "utf8");
const appJs = readFileSync(join(root, "public/app.js"), "utf8");
const stateJs = readFileSync(join(root, "public/state.js"), "utf8"); // PR7-3: DOM/collection decls moved to state.js
const appCss = readFileSync(join(root, "public/app.css"), "utf8");
const serverTs = readFileSync(join(root, "src/server.ts"), "utf8");

test("MESSAGE_MS durations are per kind", () => {
	assert.deepEqual(MESSAGE_MS, { transient: 15000, failure: Infinity });
});

test("messageDuration uses the kind's duration and falls back to transient", () => {
	assert.equal(messageDuration("transient"), 15000);
	assert.equal(messageDuration("failure"), Infinity);
	assert.equal(messageDuration("unknown"), 15000);
	assert.equal(messageDuration("toString"), 15000);
	assert.equal(messageDuration(undefined), 15000);
});

test("noticeKey is null for non-string or empty text", () => {
	assert.equal(noticeKey("transient", "chat-1", ""), null);
	assert.equal(noticeKey("transient", "chat-1", null), null);
	assert.equal(noticeKey("transient", "chat-1", undefined), null);
	assert.equal(noticeKey("transient", "chat-1", 42), null);
});

test("noticeKey is stable for the same inputs and differs across kind, conversation and text", () => {
	const key = noticeKey("failure", "chat-1", "Stopped after 3 turns.");
	assert.equal(key, noticeKey("failure", "chat-1", "Stopped after 3 turns."));
	assert.notEqual(key, noticeKey("transient", "chat-1", "Stopped after 3 turns."));
	assert.notEqual(key, noticeKey("failure", "chat-2", "Stopped after 3 turns."));
	assert.notEqual(key, noticeKey("failure", "chat-1", "Stopped after 4 turns."));
});

test("noticeAction maps clear, keep, suppress and show", () => {
	const dismissed = new Set(["dismissed"]);
	assert.equal(noticeAction(null, "shown", dismissed), "clear");
	assert.equal(noticeAction(undefined, "shown", dismissed), "clear");
	assert.equal(noticeAction("shown", "shown", dismissed), "keep");
	assert.equal(noticeAction("dismissed", "shown", dismissed), "suppress");
	assert.equal(noticeAction("new", "shown", dismissed), "show");
	assert.equal(noticeAction("new", "shown", new Set()), "show");
	assert.equal(noticeAction("dismissed", "shown", null), "show");
	// Same text in a different conversation is a different key, so it shows again.
	const inChat1 = noticeKey("failure", "chat-1", "Stopped.");
	const inChat2 = noticeKey("failure", "chat-2", "Stopped.");
	assert.notEqual(inChat1, inChat2);
	assert.equal(noticeAction(inChat2, inChat1, null), "show");
});

test("forgetDismissedFor removes only the given kind and conversation", () => {
	const chat1Failure = noticeKey("failure", "chat-1", "Stopped.");
	const chat2Failure = noticeKey("failure", "chat-2", "Stopped.");
	const transient = noticeKey("transient", undefined, "Heads up.");
	const dismissed = new Set([chat1Failure, chat2Failure, transient]);
	forgetDismissedFor(dismissed, "failure", "chat-1");
	assert.deepEqual([...dismissed], [chat2Failure, transient]);
	forgetDismissedFor(dismissed, "transient", undefined);
	assert.deepEqual([...dismissed], [chat2Failure]);
});

test("forgetDismissedFor tolerates a null or undefined set", () => {
	assert.doesNotThrow(() => forgetDismissedFor(null, "failure", "chat-1"));
	assert.doesNotThrow(() => forgetDismissedFor(undefined, "failure", "chat-1"));
});

test("message-view.js is pure: no document, window or setTimeout", () => {
	assert.ok(!messageViewJs.includes("document"), "message-view.js must not reference document");
	assert.ok(!messageViewJs.includes("window"), "message-view.js must not reference window");
	assert.ok(!messageViewJs.includes("setTimeout"), "message-view.js must not reference setTimeout");
});

test("app.js imports the message view and feeds it failure, reauth and dismiss clicks", () => {
	// PR7-2 flip (same-strength): view modules moved to public/views/; app.js spec is ./views/<name>.js.
	assert.ok(appJs.includes('from "./views/message-view.js"'), "app.js imports from ./message-view.js");
	assert.ok(appJs.includes('showNotice(msg.notice, "failure", msg.conversationId)'), "view failures stay until dismissed or replaced (VF1 sticky)");
	assert.ok(appJs.includes('showNotice(errText + " Open Settings to unlock.", "transient")'), "reauth shows transiently");
	assert.ok(appJs.includes('addEventListener("click", dismissNotice)'), "click dismisses the notice");
	assert.ok(appJs.includes("messageDuration(kind)"), "showNotice arms its timer from messageDuration(kind)");
	assert.ok(appJs.includes("Number.isFinite(noticeMs)"), "showNotice arms a timer only for finite durations; failures (Infinity) never expire (VF1)");
});

test("app.js suppress clears only a foreign failure and only failures are remembered as dismissed", () => {
	assert.ok(appJs.includes('if (action === "keep") return;'), "keep is a no-op");
	// PR7-3 flip: dismissedNoticeKeys declaration moved app.js -> state.js.
	assert.ok(stateJs.includes("const dismissedNoticeKeys = new Set();"), "dismissed failures are remembered per key across chats (state.js)");
	assert.ok(appJs.includes('if (kind === "failure") dismissedNoticeKeys.add(key);'), "dismissed failures are remembered; failures never expire on a timer (VF1)");
	assert.ok(appJs.includes('if (appState.shownNoticeKind === "failure") dismissedNoticeKeys.add(appState.shownNoticeKey);'), "dismissNotice remembers only failures");
	assert.ok(appJs.includes("forgetDismissedFor(dismissedNoticeKeys, kind, conversationId)"), "an empty failure notice forgets only that conversation's dismissals");
	assert.ok(appJs.includes("if (appState.shownNoticeKey === key)"), "expiry only clears the notice it armed");
	assert.ok(appJs.includes("appState.shownNoticeConversationId = conversationId ?? null"), "showNotice tracks the shown notice's conversation");
	assert.ok(appJs.includes("appState.shownNoticeKind = kind"), "showNotice tracks the shown notice kind");
});

test("app.css makes the notice clickable and server.ts serves message-view.js", () => {
	assert.ok(appCss.includes("#notice { cursor: pointer; }"), "notice shows a pointer cursor");
	// PR7-1 flip: PUBLIC_FILES is built from disk at startup; served-ness is pinned behaviourally in tests/static-files.test.ts (same-strength central coverage).
});
