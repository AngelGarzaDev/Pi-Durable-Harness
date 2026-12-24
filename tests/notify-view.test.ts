// BN3: pure notification decisions (notify-view.js) + statics for the wiring (Settings opt-in, view
// handler, PUBLIC_FILES). The Notification constructor itself is app.js side-effect code, not tested here.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { notificationsFor, liveKeys, attentionLiveKeys, notifyPromptNeeded, notifyDeniedPendingSignature, backgroundPendingSignature, notifySuppressedByDedupeSignature, finishedNotifications, NOTIFY_DEFAULT_TITLE, truncateBody, NOTIFY_BODY_MAX, NOTIFY_DURATIONS_MS, NOTIFY_DEFAULT_DURATION_MS, durationForKind } from "../public/views/notify-view.js";

const base = {
	prevQuestions: [], prevPushes: [], currQuestions: [], currPushes: [],
	alreadyNotified: new Set(), permission: "granted", enabled: true,
	hidden: true, focused: false, chatTitle: "Main chat",
};
const q = (key: string, question = "Which colour?") => ({ key, question, options: ["Red", "Blue"] });

test("a new question while hidden notifies once, titled with the chat, body as plain text", () => {
	const out = notificationsFor({ ...base, currQuestions: [q("k1")] });
	assert.equal(out.length, 1);
	assert.equal(out[0].title, "Main chat");
	assert.equal(out[0].body, "Which colour?");
	assert.equal(out[0].tag, "pdw-q-k1");
	assert.equal(out[0].dedupeKey, "q:k1");
	assert.equal(out[0].kind, "question");
	assert.equal(out[0].durationMs, 60_000, "an awaiting-response alert stays 1 minute");
});

test("notification lifetime is per-kind with a 1-minute default (future kinds set their own timer)", () => {
	assert.equal(NOTIFY_DURATIONS_MS.question, 60_000);
	assert.equal(NOTIFY_DURATIONS_MS.push, 60_000);
	assert.equal(NOTIFY_DEFAULT_DURATION_MS, 60_000);
	assert.equal(durationForKind("question"), 60_000);
	assert.equal(durationForKind("push"), 60_000);
	assert.equal(durationForKind("something-future"), NOTIFY_DEFAULT_DURATION_MS);
	assert.equal(durationForKind(undefined), NOTIFY_DEFAULT_DURATION_MS);
	const push = notificationsFor({ ...base, currPushes: [{ key: "p9", branch: "agent/b-x" }] });
	assert.equal(push[0].durationMs, 60_000);
	const app = readFileSync(join(import.meta.dirname, "..", "public", "app.js"), "utf8");
	assert.match(app, /setTimeout\(\(\) => \{ try \{ notification\.close\(\)/, "app.js auto-closes after the duration");
	assert.match(app, /durationForKind\(n\.kind\)/, "app.js falls back to the per-kind duration");
	assert.match(app, /clearTimeout\(dismiss\)/, "click/error cancel the pending auto-close");
});

test("the same key again (still pending last view, or already notified) does not re-notify", () => {
	assert.deepEqual(notificationsFor({ ...base, prevQuestions: [q("k1")], currQuestions: [q("k1")] }), []);
	assert.deepEqual(notificationsFor({ ...base, currQuestions: [q("k1")], alreadyNotified: new Set(["q:k1"]) }), []);
	assert.deepEqual(notificationsFor({ ...base, currQuestions: [q("k1")], alreadyNotified: ["q:k1"] }), []);
});

test("visible and focused (looking at the chat) never notifies; hidden or unfocused does", () => {
	assert.deepEqual(notificationsFor({ ...base, currQuestions: [q("k1")], hidden: false, focused: true }), []);
	assert.equal(notificationsFor({ ...base, currQuestions: [q("k1")], hidden: true, focused: true }).length, 1);
	assert.equal(notificationsFor({ ...base, currQuestions: [q("k1")], hidden: false, focused: false }).length, 1);
});

test("permission must be granted and the opt-in pref on", () => {
	assert.deepEqual(notificationsFor({ ...base, currQuestions: [q("k1")], permission: "denied" }), []);
	assert.deepEqual(notificationsFor({ ...base, currQuestions: [q("k1")], permission: "default" }), []);
	assert.deepEqual(notificationsFor({ ...base, currQuestions: [q("k1")], permission: undefined }), []);
	assert.deepEqual(notificationsFor({ ...base, currQuestions: [q("k1")], enabled: false }), []);
});

test("a new push approval notifies with the branch; a missing branch falls back gracefully", () => {
	const out = notificationsFor({ ...base, currPushes: [{ key: "p1", branch: "agent/b-x", reason: "wip" }] });
	assert.equal(out.length, 1);
	assert.match(out[0].body, /push agent\/b-x/);
	assert.match(out[0].body, /wip/);
	assert.equal(out[0].tag, "pdw-p-p1");
	const bare = notificationsFor({ ...base, currPushes: [{ key: "p2" }] });
	assert.equal(bare[0].body, "Approval needed for a git push");
});

test("bodies are truncated plain text (markup stays text); odd items are skipped", () => {
	const long = "<b>" + "x".repeat(NOTIFY_BODY_MAX + 30) + "</b>";
	const out = notificationsFor({ ...base, currQuestions: [q("k9", long), { key: 42, question: "bad key" }, null, "junk", { question: "no key" }] });
	assert.equal(out.length, 1);
	assert.ok(out[0].body.length <= NOTIFY_BODY_MAX && out[0].body.endsWith("…"));
	assert.ok(out[0].body.startsWith("<b>"), "markup is carried as text, never interpreted");
	assert.equal(truncateBody(42), "");
	assert.equal(notificationsFor({ ...base, permission: "granted", chatTitle: "", currQuestions: [q("k2")] })[0].title, "Pi Durable");
});

test("a key that disappears is forgotten (liveKeys), so a reused key can notify again", () => {
	const before = new Set(["q:k1"]);
	assert.deepEqual([...liveKeys([], [])], []);
	assert.deepEqual([...liveKeys([q("k1")], [{ key: "p1" }])].sort(), ["p:p1", "q:k1"]);
	// app.js prunes alreadyNotified to liveKeys each view; after pruning, the same key notifies afresh.
	const pruned = new Set([...before].filter((k) => liveKeys([], []).has(k)));
	assert.equal(pruned.size, 0);
	assert.equal(notificationsFor({ ...base, currQuestions: [q("k1")], alreadyNotified: pruned }).length, 1);
});

test("the wiring exists: opt-in checkbox, view-handler call, click-to-open, served module (BN statics)", () => {
	const root = join(import.meta.dirname, "..");
	const html = readFileSync(join(root, "public", "index.html"), "utf8");
	assert.match(html, /id="notify"/, "the Settings opt-in checkbox exists");
	assert.match(html, /Browser notifications/, "labelled for the user");
	const app = readFileSync(join(root, "public", "app.js"), "utf8");
	// PR7-2 flip (same-strength): view modules moved to public/views/; app.js spec is ./views/<name>.js.
	assert.match(app, /views\/notify-view\.js/, "app.js imports the helper");
	assert.match(app, /notifyPending\(appState.lastQuestions, appState.lastPushes/, "the view handler checks for new pending items");
	assert.match(app, /new Notification\(/, "notifications are actually shown");
	assert.match(app, /pdw\.notify/, "the pref is localStorage-only");
	assert.match(app, /requestPermission\(\)/, "permission is requested from the toggle gesture");
	const server = readFileSync(join(root, "src", "server.ts"), "utf8");
	// PR7-1 flip: PUBLIC_FILES is built from disk at startup; served-ness is pinned behaviourally in tests/static-files.test.ts (same-strength central coverage).
});

test("a background chat notifies even while the tab is visible and focused (QN1)", () => {
	const ctx = { ...base, hidden: false, focused: true, currQuestions: [q("k9")], chatTitle: "Other chat" };
	assert.equal(notificationsFor(ctx).length, 0, "open chat: visible+focused is looking at it, no notification");
	const out = notificationsFor({ ...ctx, isOpenChat: false });
	assert.equal(out.length, 1, "different chat open: the user is not looking at this one, notify");
	assert.equal(out[0]?.title, "Other chat");
	assert.equal(out[0]?.body, "Which colour?");
	assert.equal(notificationsFor({ ...ctx, isOpenChat: false, permission: "denied" }).length, 0, "denied still suppresses");
});

test("attentionLiveKeys unions the dedupe keys of a server attention map (QN1)", () => {
	assert.deepEqual([...attentionLiveKeys(null)], []);
	assert.deepEqual([...attentionLiveKeys({})], []);
	assert.deepEqual(
		[...attentionLiveKeys({ "2": { questions: [q("k1")], pushes: [{ key: "p1" }] }, "3": { questions: [], pushes: [] } })].sort(),
		["p:p1", "q:k1"],
	);
	assert.deepEqual([...attentionLiveKeys(new Map([[2, { questions: [q("k2")], pushes: [] }]]))], ["q:k2"]);
});

test("notifyPromptNeeded decides when to surface the in-app permission bar (QN3)", () => {
	assert.equal(notifyPromptNeeded({ permission: "default", enabled: true }), true, "default permission still needs the browser prompt");
	assert.equal(notifyPromptNeeded({ permission: "default", enabled: false }), true, "default permission needs the prompt even with the pref off");
	assert.equal(notifyPromptNeeded({ permission: "granted", enabled: false }), true, "granted but pref off: the click enables the pref");
	assert.equal(notifyPromptNeeded({ permission: "granted", enabled: true }), false, "granted and on: nothing to ask");
	assert.equal(notifyPromptNeeded({ permission: "denied", enabled: false }), false, "denied cannot be re-prompted via the API");
	assert.equal(notifyPromptNeeded({}), false, "no Notification API state: no bar");
	assert.equal(notifyPromptNeeded(null), false, "missing ctx: no bar");
});

test("notifyDeniedPendingSignature fingerprints background pending keys only (QN6)", () => {
	assert.equal(notifyDeniedPendingSignature(null, 1), "", "missing map: no signature");
	assert.equal(notifyDeniedPendingSignature({}, 1), "", "empty map: no signature");
	assert.equal(notifyDeniedPendingSignature({ "2": { questions: [], pushes: [] } }, 1), "", "no pending items: no signature");
	assert.equal(
		notifyDeniedPendingSignature({ "1": { questions: [q("open")], pushes: [] }, "2": { questions: [q("k2"), q("k1")], pushes: [{ key: "p1" }] } }, 1),
		"p:p1|q:k1|q:k2",
		"open chat excluded; remaining keys sorted into a stable signature",
	);
	assert.equal(notifyDeniedPendingSignature(new Map([[2, { questions: [q("k2")], pushes: [] }]]), 1), "q:k2", "Map input is tolerated");
	assert.equal(notifyDeniedPendingSignature({ "2": { questions: [q("k2")], pushes: [] } }, "2"), "", "string open id matches numeric chat id");
});

test("backgroundPendingSignature is the QN6 fingerprint under its general name (QN7)", () => {
	const attention = { "1": { questions: [q("open")], pushes: [] }, "2": { questions: [q("k1")], pushes: [{ key: "p1" }] } };
	assert.equal(backgroundPendingSignature(attention, 1), "p:p1|q:k1");
	assert.equal(backgroundPendingSignature(attention, 1), notifyDeniedPendingSignature(attention, 1), "the QN6 name remains an alias so existing wiring/tests keep working");
	assert.equal(backgroundPendingSignature(null, 1), "", "missing map: no signature");
});

test("notifySuppressedByDedupeSignature finds newly appeared background items already attempted (QN7)", () => {
	const ctx = (over: Record<string, unknown>) => ({
		attention: { "2": { questions: [q("k1"), q("k2")], pushes: [{ key: "p1" }] } },
		prev: {}, wasOpenId: null, openId: 1, alreadyNotified: new Set(["q:k1", "p:p1"]), ...over,
	});
	assert.equal(notifySuppressedByDedupeSignature(ctx({})), "p:p1|q:k1", "new + already attempted: suppressed, sorted; k2 not attempted so it will fire");
	assert.equal(
		notifySuppressedByDedupeSignature(ctx({ prev: { "2": { questions: [q("k1")], pushes: [{ key: "p1" }] } } })),
		"",
		"already pending at the previous update: not newly appeared, no suppression report",
	);
	assert.equal(
		notifySuppressedByDedupeSignature(ctx({ prev: { "2": { questions: [q("k1")], pushes: [] } }, wasOpenId: 2 })),
		"p:p1|q:k1",
		"chat was open at the previous update: prev resets (QN2), so its items count as newly appeared",
	);
	assert.equal(
		notifySuppressedByDedupeSignature(ctx({ attention: { "1": { questions: [q("k1")], pushes: [] }, "2": { questions: [q("k9")], pushes: [] } } })),
		"",
		"open chat excluded; a background key never attempted is not suppressed",
	);
	assert.equal(notifySuppressedByDedupeSignature(ctx({ alreadyNotified: ["q:k1"] })), "q:k1", "array alreadyNotified tolerated, same signature as a Set");
	assert.equal(notifySuppressedByDedupeSignature(null), "", "missing ctx: no signature");
	assert.equal(notifySuppressedByDedupeSignature(ctx({ attention: null })), "", "missing attention map: no signature");
});

const finCtx = { permission: "granted", enabled: true, hidden: true, focused: false, openId: 1, titles: { 1: "Main chat", 2: "Background chat" }, seq: 7 };

test("finished: a working-to-idle flip while hidden notifies with the chat title, unique tag and chatId", () => {
	const out = finishedNotifications({ 1: "Working" }, {}, finCtx);
	assert.equal(out.length, 1);
	assert.equal(out[0].title, "Main chat");
	assert.equal(out[0].body, "Finished working.");
	assert.equal(out[0].kind, "finished");
	assert.equal(out[0].tag, "pdw-f-1-7");
	assert.equal(out[0].dedupeKey, "f:1:7");
	assert.equal(out[0].chatId, 1);
	assert.equal(out[0].durationMs, NOTIFY_DURATIONS_MS.finished);
	const fromMap = finishedNotifications(new Map([[2, "Working"]]), new Map(), finCtx);
	assert.equal(fromMap.length, 1);
	assert.equal(fromMap[0].title, "Background chat");
});

test("finished: no flip, no notification", () => {
	assert.deepEqual(finishedNotifications({ 1: "Working" }, { 1: "Working" }, finCtx), []);
	assert.deepEqual(finishedNotifications({}, {}, finCtx), []);
	assert.deepEqual(finishedNotifications(null, null, finCtx), []);
});

test("finished: suppressed only when visible, focused and watching that chat; background fires", () => {
	const out = finishedNotifications({ 1: "Working", 2: "Working" }, {}, { ...finCtx, hidden: false, focused: true });
	assert.deepEqual(out.map((n) => n.key), ["2"]);
	assert.equal(finishedNotifications({ 1: "Working" }, {}, { ...finCtx, hidden: false, focused: true, openId: 2 }).length, 1);
});

test("finished: gates, per-event seq and title fallback", () => {
	assert.deepEqual(finishedNotifications({ 1: "Working" }, {}, { ...finCtx, enabled: false }), []);
	assert.deepEqual(finishedNotifications({ 1: "Working" }, {}, { ...finCtx, permission: "default" }), []);
	const again = finishedNotifications({ 1: "Working" }, {}, { ...finCtx, seq: 8, titles: {} });
	assert.equal(again[0].tag, "pdw-f-1-8");
	assert.equal(again[0].title, NOTIFY_DEFAULT_TITLE);
});

test("finished: knownIds skips chats that left the list (removed, not finished)", () => {
	assert.deepEqual(finishedNotifications({ 1: "Working", 2: "Working" }, {}, { ...finCtx, knownIds: [1] }).map((n) => n.key), ["1"]);
	assert.equal(finishedNotifications({ 1: "Working", 2: "Working" }, {}, { ...finCtx, knownIds: [] }).length, 2, "empty knownIds does not filter");
});

test("finished: invalid seq falls back to 1; visible but unfocused fires; Map cross-shape fires", () => {
	assert.equal(finishedNotifications({ 1: "Working" }, {}, { ...finCtx, seq: 0 })[0].tag, "pdw-f-1-1");
	assert.equal(finishedNotifications({ 1: "Working" }, {}, { ...finCtx, seq: "x" })[0].tag, "pdw-f-1-1");
	assert.equal(finishedNotifications({ 1: "Working" }, {}, { ...finCtx, hidden: false, focused: false }).length, 1);
	assert.equal(finishedNotifications({ 2: "Working" }, new Map(), finCtx).length, 1);
	assert.equal(finishedNotifications(new Map([[2, "Working"]]), {}, finCtx).length, 1);
});

test("finished wiring is present in app.js (statics)", () => {
	const app = readFileSync(join(import.meta.dirname, "..", "public", "app.js"), "utf8");
	assert.ok(app.includes("finishedNotifications(prevWorkingById"));
	assert.ok(app.includes("knownIds"));
	assert.ok(app.includes("n.chatId ?? chatId"));
	assert.ok(app.includes("appState.workingById = {}"));
});
