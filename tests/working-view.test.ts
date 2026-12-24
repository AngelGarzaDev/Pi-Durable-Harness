import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { WORKING_FALLBACK, workingText, workingLabelFor, workingByIdFromChats, folderHasWorking, folderWorkingChats, folderAttentionChats, folderActivityState, folderActivityChats, unreadIdsFromWorkingFlip, attentionLabelFor, formatRelativeTime, formatAbsoluteDate, failedLabelFor, failedByIdFromChats } from "../public/views/working-view.js";
import { groupByFolder } from "../public/chat-order.js";

test("workingText shows a server label and hides when idle", () => {
	assert.equal(workingText("Working… running write"), "Working… running write");
	assert.equal(workingText(null), null);
	assert.equal(workingText(undefined), null);
	assert.equal(workingText(""), null);
	assert.equal(workingText("   "), null);
	assert.equal(workingText(42), null);
	assert.equal(WORKING_FALLBACK, "Working…");
});

test("the page has a working indicator above the composer and app.js drives it from the view", () => {
	const dir = join(import.meta.dirname, "..", "public");
	const html = readFileSync(join(dir, "index.html"), "utf8");
	assert.match(html, /id="working"/);
	assert.match(html, /id="workingtext"/);
	assert.match(html, /role="status"/);
	// The indicator sits between the transcript and the composer, so scrolling the transcript cannot hide it.
	assert.ok(html.indexOf('id="working"') > html.indexOf('id="transcript"'), "indicator after transcript");
	assert.ok(html.indexOf('id="working"') < html.indexOf('id="questions"'), "indicator before the composer area");
	const app = readFileSync(join(dir, "app.js"), "utf8");
	// PR7-2 flip (same-strength): view modules moved to public/views/; app.js spec is ./views/<name>.js.
	assert.match(app, /views\/working-view\.js/);
	assert.match(app, /showWorking\(msg\.working\)/);
	assert.match(app, /workingText\(label\)/);
});

test("workingLabelFor reads server working maps and tolerates odd shapes", () => {
	assert.equal(workingLabelFor({ "7": "Working… running write" }, 7), "Working… running write");
	assert.equal(workingLabelFor({ "7": "Working… running write" }, "7"), "Working… running write");
	assert.equal(workingLabelFor(new Map([[7, "Working…"]]), 7), "Working…");
	assert.equal(workingLabelFor({ "7": "Working… running write" }, 8), null);
	assert.equal(workingLabelFor({ "7": "" }, 7), null);
	assert.equal(workingLabelFor({ "7": 42 }, 7), null);
	assert.equal(workingLabelFor(null, 7), null);
	assert.equal(workingLabelFor(undefined, 7), null);
	assert.equal(workingLabelFor({ "7": "Working…" }, null), null);
});

test("workingByIdFromChats rebuilds the map from chats rows (SWI)", () => {
	const chats = [
		{ id: 1, title: "Main chat", working: null },
		{ id: 2, title: "Busy", working: "Working… waiting on ask_user" },
		{ id: 3, title: "Idle", working: "" },
		{ id: 4, title: "Odd", working: 42 },
		null,
		"junk",
	];
	assert.deepEqual(workingByIdFromChats(chats), { "2": "Working… waiting on ask_user" });
	assert.deepEqual(workingByIdFromChats(null), {});
	assert.deepEqual(workingByIdFromChats(undefined), {});
	assert.deepEqual(workingByIdFromChats("nope"), {});
});

test("folderHasWorking flags a group with any working chat (SWI folder dot)", () => {
	const chats = [{ id: 1 }, { id: 2 }, { id: 3 }];
	assert.equal(folderHasWorking(chats, { "2": "Working…" }), true);
	assert.equal(folderHasWorking(chats, {}), false);
	assert.equal(folderHasWorking(chats, null), false);
	assert.equal(folderHasWorking([], { "2": "Working…" }), false);
	assert.equal(folderHasWorking(null, { "2": "Working…" }), false);
});

test("folderWorkingChats finds a working chat in a real groupByFolder group (appState.collapsed-folder dot regression)", () => {
	// groupByFolder carries [chat, isChild] pairs; the old folder-dot filter read .id off the pair
	// (undefined) and found nothing, so a collapsed folder showed no activity indicator.
	const chats = [
		{ id: 1, title: "Main", folder: "" },
		{ id: 2, title: "Busy chat", folder: "proj", working: "Working…" },
		{ id: 3, title: "Idle chat", folder: "proj", working: null },
		{ id: 4, title: "Busy fork", folder: "proj", parentId: 3, working: "Working… running write" },
	];
	const group = groupByFolder(chats, 1).find((g) => g.folder === "proj");
	assert.ok(group, "proj group exists");
	const workingById = workingByIdFromChats(chats);
	assert.deepEqual(folderWorkingChats(group.chats, workingById).map((c) => c.title), ["Busy fork", "Busy chat"]);
	assert.deepEqual(folderWorkingChats(group.chats, {}), []);
	assert.deepEqual(folderWorkingChats(null, workingById), []);
	// Plain chat lists (no pairs) are tolerated too.
	assert.deepEqual(folderWorkingChats(chats, workingById).map((c) => c.id), [2, 4]);
});

test("the sidebar renders the working marker and handles chats-working flips (SWI)", () => {
	const dir = join(import.meta.dirname, "..", "public");
	const app = readFileSync(join(dir, "app.js"), "utf8");
	assert.match(app, /workingLabelFor\(appState.workingById, c\.id\)/, "chat rows read the working map");
	assert.match(app, /chat-working-dot/, "a working row gets the spinner dot");
	assert.match(app, /folder-working-spinner/, "a folder with a working chat gets the single spinning header indicator");
	assert.match(app, /folder-attention-dot/, "a folder with a chat waiting for input gets the blinking header dot");
	assert.match(app, /"chats-working": onChatsWorkingMessage/, "flip messages re-render the sidebar"); // PR7-5 flip: HANDLERS key
	assert.match(app, /workingByIdFromChats\(msg\.chats\)/, "chats messages rebuild the working map");
	const html = readFileSync(join(dir, "index.html"), "utf8");
	const css = readFileSync(join(dir, "app.css"), "utf8");
	assert.match(css, /\.chat-working-dot/, "spinner dot CSS exists");
	assert.match(css, /\.folder-working-spinner/, "folder spinner CSS exists");
	assert.match(css, /\.folder-attention-dot/, "folder attention dot CSS exists");
	assert.match(app, /folder-unread-dot/, "a folder with an unread chat gets the solid header dot (FOLDER-UNREAD)");
	assert.match(css, /\.folder-unread-dot/, "folder unread dot CSS exists");
});

test("the working dot is not clipped away by a long chat title (SWIF1)", () => {
	const dir = join(import.meta.dirname, "..", "public");
	const app = readFileSync(join(dir, "app.js"), "utf8");
	assert.match(app, /className = "chat-title"/, "chat and folder labels render in a truncating span");
	assert.ok(app.indexOf("b.append(name)") > -1 && app.indexOf("b.append(name)") < app.indexOf("b.append(dot)"), "dot is a flex sibling after the title span, not inline text after it");
	const html = readFileSync(join(dir, "index.html"), "utf8");
	const css = readFileSync(join(dir, "app.css"), "utf8");
	assert.match(css, /#chats button\.chat \{ display: flex/, "chat button is a flex row");
	assert.match(css, /#chats \.chat-title \{[^}]*min-width: 0[^}]*text-overflow: ellipsis[^}]*white-space: nowrap/, "title span truncates");
	assert.match(css, /\.chat-working-dot \{[^}]*flex: 0 0 auto/, "dot never shrinks");
	assert.match(css, /\.folder-working-spinner \{[^}]*flex: 0 0 auto/, "folder spinner never shrinks");
	assert.match(css, /\.folder-attention-dot \{[^}]*flex: 0 0 auto/, "folder attention dot never shrinks");
	assert.match(css, /\.folder-unread-dot \{[^}]*flex: 0 0 auto/, "folder unread dot never shrinks");
});

test("folderActivityState aggregates one folder state: attention beats working, open chat included (FSPIN1)", () => {
	const chats = [
		{ id: 1, title: "Main", folder: "" },
		{ id: 2, title: "Busy", folder: "proj", working: "Working\u2026" },
		{ id: 3, title: "Waiting", folder: "proj", working: null },
		{ id: 4, title: "Idle", folder: "proj", working: null },
	];
	const group = groupByFolder(chats, 1).find((g) => g.folder === "proj");
	assert.ok(group, "proj group exists");
	const workingById = workingByIdFromChats(chats);
	const attentionById = { "3": { questions: [{ text: "?" }] } };
	assert.deepEqual(folderAttentionChats(group.chats, attentionById).map((c) => c.id), [3]);
	assert.equal(folderActivityState(group.chats, workingById, attentionById), "attention");
	assert.equal(folderActivityState(group.chats, workingById, {}), "working");
	assert.equal(folderActivityState(group.chats, {}, {}), null);
	// The waiting chat is the open (focused) one: it still blinks, and attention still beats
	// the working spinner of the other chat in the folder (user request 2026-12-10).
	assert.deepEqual(folderAttentionChats(group.chats, attentionById).map((c) => c.id), [3]);
	assert.equal(folderActivityState(group.chats, {}, attentionById), "attention");
	assert.equal(folderActivityState(group.chats, workingById, attentionById), "attention");
	assert.deepEqual(folderAttentionChats(null, attentionById), []);
	assert.equal(folderActivityState(null, workingById, attentionById), null);
	assert.equal(folderActivityState(undefined, null, null), null);
});

test("folderActivityChats lists one entry per affected chat: per-chat attention beats working (FOLDER-ACTIVITY)", () => {
	const chats = [
		{ id: 1, title: "Main", folder: "" },
		{ id: 2, title: "Busy", folder: "proj", working: "Working\u2026 running" },
		{ id: 3, title: "Waiting", folder: "proj", working: "Working\u2026 parked" },
		{ id: 4, title: "Idle", folder: "proj", working: null },
		{ id: 5, title: "Elsewhere", folder: "other", working: "Working\u2026" },
	];
	const group = groupByFolder(chats, 1).find((g) => g.folder === "proj");
	assert.ok(group, "proj group exists");
	const workingById = workingByIdFromChats(chats);
	const attentionById = { "3": { questions: [{ text: "?" }] } };
	const entries = folderActivityChats(group.chats, workingById, attentionById);
	assert.deepEqual(entries.map((e) => e.chat.id), [3, 2], "group order (newest first); idle and other-folder chats excluded");
	assert.deepEqual(entries.map((e) => e.kind), ["attention", "working"], "parked chat shows attention only (per-chat precedence, mirrors the rows)");
	assert.equal(entries[0].label, "Waiting for your answer");
	assert.equal(entries[1].label, "Working\u2026 running");
	assert.deepEqual(folderActivityChats(group.chats, workingById, {}).map((e) => e.chat.id), [3, 2], "without attention the parked chat reads as working");
	assert.deepEqual(folderActivityChats(null, workingById, attentionById), []);
	assert.deepEqual(folderActivityChats(undefined, null, null), []);
	const withUnread = folderActivityChats(group.chats, workingById, attentionById, { "4": true });
	assert.deepEqual(withUnread.map((e) => e.chat.id), [4, 3, 2], "idle unread chat listed in group order (FOLDER-UNREAD)");
	assert.deepEqual(withUnread.map((e) => e.kind), ["unread", "attention", "working"], "unread is the per-chat fallthrough kind");
	assert.equal(withUnread[0].label, "Unread");
	const busyUnread = folderActivityChats(group.chats, workingById, attentionById, { "2": true, "3": true });
	assert.deepEqual(busyUnread.map((e) => e.kind), ["attention", "working"], "per-chat attention/working beat unread, mirroring the chat rows");
	assert.deepEqual(folderActivityChats(group.chats, {}, {}, new Map([[4, true]])).map((e) => e.chat.id), [4], "Map unreadById tolerated");
	assert.deepEqual(folderActivityChats(group.chats, {}, {}, new Map([["4", true]])).map((e) => e.chat.id), [4], "string-keyed Map unreadById tolerated");
	assert.deepEqual(folderActivityChats(group.chats, {}, {}, { "4": false }), [], "a false unread flag never shows");
	assert.deepEqual(folderActivityChats([{ id: 9, title: "Solo" }], {}, {}, { "9": true }).map((e) => e.chat.id), [9], "plain chat objects can be unread");
	assert.deepEqual(folderActivityChats(group.chats, {}, {}, null), [], "null unreadById tolerated");
	assert.deepEqual(folderActivityChats([{ id: 9, title: "Solo" }], { "9": "Working\u2026" }, {}).map((e) => e.chat.id), [9], "plain chat objects tolerated");
});

test("the collapsed folder header shows one indicator per affected chat (FOLDER-ACTIVITY)", () => {
	const dir = join(import.meta.dirname, "..", "public");
	const app = readFileSync(join(dir, "app.js"), "utf8");
	assert.match(app, /const activityChats = folderActivityChats\(group\.chats, appState.workingById, appState.attentionById, appState.unreadById\)/, "per-chat activity entries come from the pair-aware helper (open chat included)");
	assert.doesNotMatch(app, /const activityState = folderActivityState/, "the one folder-wide aggregated state no longer drives the header (per-chat precedence instead)");
	assert.doesNotMatch(app, /group\.chats\.filter\(\(c\) => workingLabelFor\(appState.workingById, c\.id\)\)/, "the old filter read .id off [chat, child] pairs and never matched");
	assert.match(app, /for \(const activity of activityChats\)/, "one icon per affected chat (owner 2026-12-24, supersedes the FSPIN1 single icon)");
	assert.doesNotMatch(app, /folder-working-dot/, "old per-chat pulsing dot class is gone from app.js");
	assert.match(app, /dot\.className = activity\.kind === "attention" \? "folder-attention-dot" : activity\.kind === "working" \? "folder-working-spinner" : "folder-unread-dot"/, "each affected chat gets its kind icon: attention dot, working spinner, or unread dot");
	assert.match(app, /if \(isCollapsed && activityChats\.length\)/, "per-chat folder icons only render when the folder is collapsed");
	assert.ok(app.indexOf("h.append(fname)") > -1 && app.indexOf("h.append(fname)") < app.indexOf("folder-attention-dot") && app.indexOf("folder-attention-dot") < app.indexOf("h.title"), "indicator renders right after the folder name");
	assert.doesNotMatch(app, /hasHiddenWorking/, "the old hidden-only single-dot gate stays gone");
	const html = readFileSync(join(dir, "index.html"), "utf8");
	const css = readFileSync(join(dir, "app.css"), "utf8");
	assert.match(css, /@keyframes pdw-spin/, "spin keyframes exist");
	assert.doesNotMatch(css, /button\.folder \.chat-title \{[^}]*flex: 1/, "the folder name never grows full-width (that pushed the dot to the right edge)");
	assert.match(css, /#chats button\.folder \.chat-title \{[^}]*flex: 0 1 auto/, "the folder name keeps its natural width so the indicator sits next to it, still truncating when long");
	assert.doesNotMatch(css, /grant-badge/, "the GitHub badge styles are gone from the folder row (GH-TAG-REMOVE)");
	assert.doesNotMatch(app, /grant-badge/, "no GitHub grant badge renders on the folder row (GH-TAG-REMOVE)");
	assert.match(css, /\.folder-working-spinner \{[^}]*margin-left: \.45rem/, "the activity spinner keeps its place right after the folder name");
	assert.match(css, /\.folder-attention-dot \{[^}]*margin-left: \.45rem/, "the activity dot keeps its place right after the folder name");
	assert.match(css, /\.folder-unread-dot \{[^}]*background: var\(--accent\)/, "folder unread dot uses the accent colour like the chat unread dot");
	assert.match(css, /@keyframes pdw-pulse/, "pulse keyframes exist");
	assert.doesNotMatch(css, /\.folder-working-dot/, "old folder dot CSS removed");
	assert.match(css, /\.folder-working-spinner \{[^}]*animation: pdw-spin/, "folder spinner spins");
	assert.match(css, /#working \.spinner \{[^}]*animation: pdw-spin/, "composer working spinner spins");
	assert.match(css, /\.chat-working-dot \{[^}]*animation: pdw-spin/, "sidebar working dot spins");
	assert.match(css, /\.folder-attention-dot \{[^}]*animation: pdw-pulse/, "folder attention dot blinks (pulse)");
	const reducedBlocks = [...css.matchAll(/@media \(prefers-reduced-motion: reduce\) \{/g)].map((m) => {
		let i = css.indexOf("{", m.index ?? 0);
		let depth = 0;
		const start = i;
		for (; i < css.length; i++) {
			if (css[i] === "{") depth++;
			else if (css[i] === "}") { depth--; if (depth === 0) break; }
		}
		return css.slice(start + 1, i);
	});
	assert.ok(reducedBlocks.length >= 2, "reduced-motion blocks exist for the attention/focus stops (SPIN1 scan)");
	assert.doesNotMatch(reducedBlocks.join("\n"), /(\.spinner|chat-working-dot|folder-working-spinner)/, "working spinners keep spinning under reduced motion (SPIN1, owner bug 2026-12-19); only the attention/focus pulses stop");
	assert.doesNotMatch(reducedBlocks.join("\n"), /\*\s*\{[^}]*animation:\s*none/, "no universal reduced-motion stop either (SPIN1)");
	assert.match(css, /\.chat-attention-dot, \.folder-attention-dot \{ animation: none; \}/, "reduced motion stops the folder blink");
});

test("unreadIdsFromWorkingFlip flags chats that stopped working while not open (UNREAD1)", () => {
	assert.deepEqual(unreadIdsFromWorkingFlip({ "2": "Working\u2026", "3": "Working\u2026", "4": "Working\u2026" }, { "3": "Working\u2026" }, 3), ["2", "4"]);
	assert.deepEqual(unreadIdsFromWorkingFlip({ "2": "Working\u2026", "4": "Working\u2026" }, {}, "2"), ["4"]);
	assert.deepEqual(unreadIdsFromWorkingFlip({ "2": "Working\u2026" }, { "2": "Working\u2026" }, null), []);
	assert.deepEqual(unreadIdsFromWorkingFlip({}, { "2": "Working\u2026" }, null), []);
	assert.deepEqual(unreadIdsFromWorkingFlip(null, {}, null), []);
	assert.deepEqual(unreadIdsFromWorkingFlip(new Map([[7, "Working\u2026"]]), {}, null), ["7"]);
});

test("the sidebar renders a solid unread dot next to the chat name and clears it on open (UNREAD1)", () => {
	const dir = join(import.meta.dirname, "..", "public");
	const app = readFileSync(join(dir, "app.js"), "utf8");
	assert.match(app, /chat-unread-dot/, "an unread chat row gets the solid dot");
	assert.match(app, /else if \(appState.unreadById\[String\(c\.id\)\] && c\.id !== appState.openId\)/, "unread dot shows only when not working and not open");
	assert.match(app, /noteWorkingMap\(workingByIdFromChats\(msg\.chats\)\)/, "chats messages feed flip detection");
	assert.match(app, /noteWorkingMap\(msg\.working/, "chats-working flips feed flip detection");
	assert.match(app, /delete appState.unreadById\[String\(appState.openId\)\]/, "opening a chat clears its unread dot");
	// PR7-3 flip: unreadKey const moved app.js -> state.js.
	assert.match(readFileSync(join(dir, "state.js"), "utf8"), /pdw-unread-chats/, "unread state persists in localStorage (state.js)");
	const html = readFileSync(join(dir, "index.html"), "utf8");
	const css = readFileSync(join(dir, "app.css"), "utf8");
	assert.match(css, /\.chat-unread-dot \{[^}]*flex: 0 0 auto[^}]*background: var\(--accent\)/, "unread dot is a solid filled flex item");
	assert.doesNotMatch(css, /\.chat-unread-dot \{[^}]*animation:/, "unread dot is solid, not animated");
});

test("attentionLabelFor labels a pending question/push and ignores odd shapes (QN1)", () => {
	assert.equal(attentionLabelFor({ "2": { questions: [{ key: "k", question: "Which?" }], pushes: [] } }, 2), "Waiting for your answer");
	assert.equal(attentionLabelFor({ "2": { questions: [], pushes: [{ key: "p" }] } }, "2"), "Waiting for your approval");
	assert.equal(attentionLabelFor({ "2": true }, 2), "Waiting for your input");
	assert.equal(attentionLabelFor(new Map([[3, { questions: [{ key: "k" }], pushes: [] }]]), 3), "Waiting for your answer");
	assert.equal(attentionLabelFor({ "2": { questions: [], pushes: [] } }, 2), null);
	assert.equal(attentionLabelFor({ "2": { questions: "nope" } }, 2), null);
	assert.equal(attentionLabelFor(null, 2), null);
	assert.equal(attentionLabelFor(undefined, 2), null);
});

test("the sidebar blinks the solid dot for a chat awaiting the user, even the open one (QN1)", () => {
	const dir = join(import.meta.dirname, "..", "public");
	const app = readFileSync(join(dir, "app.js"), "utf8");
	assert.match(app, /attentionLabelFor\(appState.attentionById, c\.id\)/, "row checks the attention map");
	assert.match(app, /dot\.className = "chat-attention-dot"/, "awaiting chat gets the blinking dot");
	assert.doesNotMatch(app, /if \(att && c\.id !== appState.openId\)/, "the open (focused) waiting chat still blinks instead of falling through to the working spinner");
	assert.ok(app.indexOf("chat-attention-dot") < app.indexOf("chat-working-dot"), "blinking dot takes precedence over the working spinner");
	assert.ok(app.indexOf("chat-attention-dot") < app.indexOf("chat-unread-dot"), "blinking dot takes precedence over the steady unread dot");
	assert.match(app, /noteAttentionMap\(msg\.attention/, "both chats and chats-working feed the attention map");
	assert.match(app, /isOpenChat: false/, "background-chat notifications are not suppressed by a focused tab");
	assert.match(app, /appState.attentionOpenId = appState.openId/, "the open chat at the previous attention update is tracked (QN2)");
	assert.match(app, /String\(id\) === String\(wasOpenId\) \? \[\]/, "a chat that just stopped being open counts its pending items as newly appeared (QN2)");
	assert.match(app, /notifyPromptNeeded/, "the permission-bar gate helper is consulted (QN3)");
	assert.match(app, /maybeShowNotifyBar\(\)/, "a blocked background notification surfaces the permission bar (QN3)");
	assert.match(app, /fireCurrentAttentionNotifications/, "granting from the bar alerts for the currently parked item (QN3)");
	const html = readFileSync(join(dir, "index.html"), "utf8");
	const css = readFileSync(join(dir, "app.css"), "utf8");
	assert.match(css, /\.chat-attention-dot \{[^}]*animation: pdw-pulse/, "attention dot blinks via the pulse keyframes");
	assert.match(css, /\.chat-attention-dot \{[^}]*background: var\(--attn\)/, "attention dot is a solid filled amber dot");
	assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{[^}]*\.chat-attention-dot, \.folder-attention-dot \{ animation: none; \}/, "reduced motion stops the blink");
	assert.match(html, /id="notifybar"/, "sidebar carries the notification permission bar (QN3)");
	assert.match(html, /id="notifyallow"/, "the bar has an Allow button that makes the browser request (QN3)");
	assert.doesNotMatch(html, /id="notifytest"/, "there is no test-notification button (removed by user request, 2026-12-10)");
	assert.doesNotMatch(app, /getElementById\("notifytest"\)/, "no test-notification button is wired up");
	assert.doesNotMatch(app, /new Notification\("Pi Durable test"/, "no diagnostic test notification is fired");
	assert.ok(app.indexOf("new Notification(n.title") < app.indexOf("notifiedKeys.add(n.dedupeKey)"), "a dedupe key is only burned after a successful Notification construction (QN4)");
	assert.match(app, /console\.warn\("notification failed:/, "constructor failures are surfaced, not swallowed (QN4)");
});

test("notification delivery failures surface and first-load titles resolve (QN6)", () => {
	const dir = join(import.meta.dirname, "..", "public");
	const app = readFileSync(join(dir, "app.js"), "utf8");
	assert.match(app, /notification\.onerror/, "live alerts listen for post-creation delivery failure (QN6)");
	assert.match(app, /console\.warn\("notification error:/, "onerror failures are surfaced, not swallowed (QN6)");
	assert.match(app, /notifiedKeys\.delete\(n\.dedupeKey\)/, "a failed delivery releases its dedupe key so a later update can retry (QN6)");
	assert.match(app, /notifyDeniedPendingSignature\(appState.attentionById, appState.openId\)/, "denied permission is reported for background pending chats (QN6)");
	assert.match(app, /blocked for this site/, "the denied toast tells the user to fix browser site settings (QN6)");
	assert.ok(app.indexOf("appState.lastChats = msg.chats") < app.indexOf("noteAttentionMap(msg.attention"), "the chats handler stores chat titles before handling attention, so first-load alerts use the chat name (QN6)");
});

test("the last silent notification gates are surfaced in a toast (QN7)", () => {
	const dir = join(import.meta.dirname, "..", "public");
	const app = readFileSync(join(dir, "app.js"), "utf8");
	assert.match(app, /backgroundPendingSignature\(appState.attentionById, appState.openId\)/, "unsupported-origin alerts are deduped by the background pending signature (QN7)");
	assert.match(app, /not available on this origin/, "a missing Notification API (non-secure origin) is reported instead of staying silent (QN7)");
	assert.match(app, /secure context \(HTTPS, or localhost\/127\.0\.0\.1\)/, "the unsupported toast names the origins that do get alerts (QN7)");
	assert.match(app, /notifySuppressedByDedupeSignature\(\{ attention: appState.attentionById, prev, wasOpenId, openId: appState.openId, alreadyNotified: notifiedKeys \}\)/, "dedupe-suppressed background items are detected from the pre-fire snapshot (QN7)");
	assert.match(app, /already attempted this session, so no new alert was sent/, "the dedupe-suppressed toast explains why no alert arrived (QN7)");
	assert.ok(
		app.indexOf("notifySuppressedByDedupeSignature") < app.indexOf("fireNotifications(notificationsFor({", app.indexOf("function noteAttentionMap")),
		"the suppressed snapshot is taken before firing, so just-fired keys never count as suppressed (QN7)",
	);
});

test("formatRelativeTime renders just now / Nm / Nh / Nd / absolute ISO date (Card 4D)", () => {
	const now = Date.UTC(2026, 11, 14, 12, 0, 0);
	assert.equal(formatRelativeTime(null, now), "");
	assert.equal(formatRelativeTime(undefined, now), "");
	assert.equal(formatRelativeTime("recently", now), "");
	assert.equal(formatRelativeTime(Number.NaN, now), "");
	assert.equal(formatRelativeTime(now, now), "just now");
	assert.equal(formatRelativeTime(now - 59_999, now), "just now");
	assert.equal(formatRelativeTime(now + 60_000, now), "just now", "a future stamp reads as just now");
	assert.equal(formatRelativeTime(now - 60_000, now), "1m");
	assert.equal(formatRelativeTime(now - 59 * 60_000, now), "59m");
	assert.equal(formatRelativeTime(now - 60 * 60_000, now), "1h");
	assert.equal(formatRelativeTime(now - 23 * 3_600_000, now), "23h");
	assert.equal(formatRelativeTime(now - 24 * 3_600_000, now), "1d");
	assert.equal(formatRelativeTime(now - 6 * 86_400_000, now), "6d");
	// >=7d: deterministic UTC ISO date (YYYY-MM-DD), pinned here.
	assert.equal(formatRelativeTime(now - 7 * 86_400_000, now), "2026-12-07");
	assert.equal(formatRelativeTime(Date.UTC(2025, 0, 2), now), "2025-01-02");
	assert.equal(formatAbsoluteDate(now), "2026-12-14");
	assert.equal(formatAbsoluteDate(null), "");
	assert.equal(formatAbsoluteDate(1e20), "", "an out-of-range stamp has no absolute date");
});

test("failedLabelFor / failedByIdFromChats read server failed maps and tolerate odd shapes (Card 4D)", () => {
	assert.equal(failedLabelFor({ "7": "boom" }, 7), "boom");
	assert.equal(failedLabelFor({ "7": "boom" }, "7"), "boom");
	assert.equal(failedLabelFor(new Map([[7, "boom"]]), 7), "boom");
	assert.equal(failedLabelFor({ "7": "" }, 7), null);
	assert.equal(failedLabelFor({ "7": 42 }, 7), null);
	assert.equal(failedLabelFor({ "7": "boom" }, 8), null);
	assert.equal(failedLabelFor(null, 7), null);
	assert.deepEqual(failedByIdFromChats([
		{ id: 1, failed: null },
		{ id: 2, failed: "The model returned an error: boom." },
		{ id: 3, failed: "" },
		null,
	]), { "2": "The model returned an error: boom." });
	assert.deepEqual(failedByIdFromChats(null), {});
	assert.deepEqual(failedByIdFromChats("nope"), {});
});

test("the sidebar shows relative chat time and the red failed dot, below working and above unread (Card 4D)", () => {
	const dir = join(import.meta.dirname, "..", "public");
	const app = readFileSync(join(dir, "app.js"), "utf8");
	assert.match(app, /formatRelativeTime\(c\.updatedAt, Date\.now\(\)\)/, "chat rows render relative time from updatedAt");
	assert.match(app, /className = "chat-time"/, "the time span carries the chat-time class");
	assert.match(app, /time\.title = absTime/, "the time span title is the absolute date");
	assert.match(app, /failedLabelFor\(appState.failedById, c\.id\)/, "chat rows read the failed map");
	assert.match(app, /chat-failed-dot/, "a failed chat row gets the red dot");
	assert.match(app, /Last run failed/, "the failed dot is labelled");
	assert.match(app, /noteFailedMap\(failedByIdFromChats\(msg\.chats\)\)/, "chats messages feed the failed map");
	assert.match(app, /noteFailedMap\(msg\.failed/, "chats-working flips feed the failed map");
	assert.ok(app.indexOf("chat-attention-dot") < app.indexOf("chat-failed-dot"), "attention takes precedence over failed");
	assert.ok(app.indexOf("chat-working-dot") < app.indexOf("chat-failed-dot"), "working takes precedence over failed");
	assert.ok(app.indexOf("chat-failed-dot") < app.indexOf("chat-unread-dot"), "failed takes precedence over unread");
	// Rail rows use the same marker helper (trivial same-pattern branch).
	assert.match(app, /failedLabelFor\(appState.failedById, pair\[0\]\.id\)/, "rail rows read the failed map too");
	const css = readFileSync(join(dir, "app.css"), "utf8");
	assert.match(css, /\.chat-time \{[^}]*color: var\(--muted\)/, "chat-time is muted");
	assert.match(css, /\.chat-failed-dot \{[^}]*background: var\(--err\)/, "failed dot is red via --err");
	assert.match(css, /\.rail-chat \.chat-failed-dot/, "the rail positions the failed dot like the other markers");
	// Server side: chatList carries updatedAt + failed per row; chats-working adds the failed map.
	const server = readFileSync(join(import.meta.dirname, "..", "src", "server.ts"), "utf8");
	assert.match(server, /updatedAt: chatActivity\[String\(r\.id\)\] \?\? null/, "chatList rows carry updatedAt");
	assert.match(server, /failed: failedById\[String\(r\.id\)\] \?\? null/, "chatList rows carry failed");
	assert.match(server, /type: "chats-working", working, attention, failed: workingTracker\.failedMap\(\)/, "chats-working carries the failed map");
});
