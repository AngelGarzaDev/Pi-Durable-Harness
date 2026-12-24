// Chat panel drawer + header wiring (Phase 4, Card 4B): static pins on the page shell, the drawer
// CSS, and the app.js wiring for the model chip, context ring, elapsed timer, Usage tab and the
// branch/delete footer. Behaviour of the pure helpers lives in header-view.test.ts; no DOM execution.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
const css = readFileSync(new URL("../public/app.css", import.meta.url), "utf8");
const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
const stateJs = readFileSync(new URL("../public/state.js", import.meta.url), "utf8");

const segment = (from: string, to: string) => {
	const start = app.indexOf(from);
	assert.ok(start >= 0, `${from} is in app.js`);
	const end = app.indexOf(to, start);
	assert.ok(end > start, `${from} is followed by ${to}`);
	return app.slice(start, end);
};

test("the chat panel is a body-level aside after #main with four tabs and its header/working/footer elements", () => {
	assert.match(html, /<aside id="chatpanel" hidden aria-label="Chat panel">/, "the drawer starts hidden");
	assert.ok(html.indexOf('<div id="main">') < html.indexOf('<aside id="chatpanel"'), "the drawer sits after #main, outside the header");
	for (const tab of ["options", "instructions", "schedules", "usage"]) {
		assert.ok(html.includes(`data-chattab="${tab}"`), `tab button ${tab} exists`);
		assert.ok(html.includes(`data-chatpanel="${tab}"`), `tab section ${tab} exists`);
	}
	assert.ok(html.includes('<button type="button" role="tab" data-chattab="schedules" aria-selected="false" id="chattab-schedules" aria-controls="chatpanel-schedules">Schedules<span id="schedcount"></span></button>'), "the Schedules tab carries the count span");
	assert.ok(html.includes('id="chattab-options" aria-controls="chatpanel-options" tabindex="0"'), "PR8-3: the initially selected Options tab carries static tabindex=0 after aria-controls");
	assert.ok(!html.includes('<details id="chatsettings"'), "the old settings popover is gone from the shell");
	assert.ok(!app.includes("chatsettings"), "no client code still references the old popover");
	for (const id of ["crumb", "modelchip", "ctxring", "ringfill", "ctxpcttext", "chatpanelbtn", "workingelapsed", "usagelist", "branchchat", "deletechat"]) {
		assert.ok(html.includes(`id="${id}"`), `#${id} is in the shell`);
	}
	assert.match(html, /<button type="button" id="modelchip" class="ghost chipbtn btn-ghost" hidden>/, "the model chip starts hidden (PR8-1 appends btn-ghost)");
	assert.ok(html.includes('<button type="button" id="branchchat" class="btn" disabled>Branch this chat</button>'), "the footer Branch starts disabled (PR8-1 appends btn)");
	assert.ok(html.includes('<button type="button" id="deletechat" class="btn btn-danger" hidden>Delete chat</button>'), "the footer Delete starts hidden");
	assert.ok(html.includes('<span id="workingelapsed" aria-hidden="true"></span>'), "the elapsed span is aria-hidden inside #working");
});

test("openChatPanel/closeChatPanel/setChatTab own the drawer: aria-expanded, focus and the active tab", () => {
	// PR7-3 flip: const chatList moved to state.js; segment now ends at the tabButtons loop in app.js.
	// PR7-3 flip: segment end anchor was const chatList (now state.js); ends at chatsClose.onclick in app.js.
	const panel = segment("function setChatTab(name)", "chatsClose.onclick");
	assert.ok(panel.includes('const active = tabButtons.some((b) => b.dataset.chattab === name) ? name : "options";'), "an unknown tab falls back to options");
	assert.ok(panel.includes('b.setAttribute("aria-selected", String(selected));'), "setChatTab syncs aria-selected");
	assert.ok(panel.includes("for (const s of tabSections) s.hidden = s.dataset.chatpanel !== active;"), "setChatTab shows only the active section");
	assert.ok(panel.includes('panelBtn.setAttribute("aria-expanded", "true");'), "openChatPanel expands the header button");
	assert.ok(panel.includes('panelBtn.setAttribute("aria-expanded", "false");'), "closeChatPanel collapses the header button");
	assert.ok(panel.includes("panelCloseBtn.focus();"), "opening focuses the close button");
	assert.ok(panel.includes("if (restoreFocus) panelBtn.focus();"), "closing can restore focus to the header button");
	assert.ok(panel.includes('panelBtn.onclick = () => { if (panelEl.hidden) openChatPanel(); else closeChatPanel(true); };'), "the header button toggles the drawer");
});

test("app.js imports the header-view helpers and reads the Part B elements once, with pathLength set for the ring", () => {
	// PR7-2 flip (same-strength): view modules moved to public/views/; app.js spec is ./views/<name>.js.
	assert.ok(app.includes('import { contextRing, modelChipText, usageRows, formatElapsed, folderLabelText, isUnfiledFolder } from "./views/header-view.js";'), "the Part B helpers join folderLabelText in one import");
	for (const [name, id] of [["modelChipEl", "modelchip"], ["ctxRingEl", "ctxring"], ["ringFillEl", "ringfill"], ["ctxPctEl", "ctxpcttext"], ["usageListEl", "usagelist"], ["workingElapsedEl", "workingelapsed"], ["branchBtn", "branchchat"], ["deleteBtn", "deletechat"]] as const) {
		// checkJs CJ1 flip (same-strength): branchBtn carries the JSDoc HTMLButtonElement cast in state.js.
		const expected = name === "branchBtn" ? `const branchBtn = /** @type {HTMLButtonElement | null} */ (document.getElementById("branchchat"));` : `const ${name} = document.getElementById("${id}");`;
		assert.ok(stateJs.includes(expected), `${name} reads #${id} (state.js)`);
	}
	assert.ok(app.includes('ringFillEl.setAttribute("pathLength", "1");'), "the ring fill uses pathLength=1 so the dasharray is a plain fraction");
	assert.ok(stateJs.includes("workingSince: null,") && stateJs.includes("workingTimer: null,"), "the elapsed timer state is module-level (appState container)");
	assert.ok(stateJs.includes("lastBranchEntryId: null,"), "the footer branch target is module-level (appState container)");
});

test("the view fan-out drives the model chip, context ring and Usage tab beside the stats", () => {
	// PR7-5 flip (same-strength): dispatch is HANDLERS + named handler fns now; anchors are fn names.
	const view = segment("function onViewMessage(msg)", "function onResultKind(msg)");
	// Arch E2 flip (same-strength): settings shows now read the merged last-known ledger (settings.*) because patches carry settings only when changed; call order unchanged.
	// TOOL-LOSS reviewer finding 4 flip (same-strength): showChatStats now also receives msg.conversationId so the locked-notice Unlock targets the rendered chat, not socket.active.
	const order = ["showThinking(settings.thinking, settings.model)", "showChatModel(settings.model)", "showModelChip(settings.model, settings.thinking)", "showChatStats(msg.stats, msg.conversationId)", "showContextRing(msg.stats)", "renderUsage(msg.stats)"].map((s) => view.indexOf(s));
	assert.ok(order.every((n) => n >= 0), "all six header/stats calls are in the view branch");
	assert.deepEqual([...order].sort((a, b) => a - b), order, "the chip follows showThinking and the ring/usage appState.follow showChatStats");
	const chip = segment("function showModelChip(model, thinking)", "modelChipEl.onclick");
	assert.ok(chip.includes("const text = modelChipText(model, thinking);"), "the chip text comes from modelChipText");
	assert.ok(chip.includes("modelChipEl.hidden = text === null;"), "the chip hides when no usable model is known");
	assert.ok(app.includes('modelChipEl.onclick = () => openChatPanel("options");'), "the chip opens the panel on Options");
	const ring = segment("function showContextRing(stats)", "ctxRingEl.onclick");
	assert.ok(ring.includes("const ring = contextRing(stats);"), "the ring comes from contextRing");
	assert.ok(ring.includes("if (ring.fraction === null) { ctxRingEl.hidden = true; return; }"), "the ring hides without a usable fill");
	assert.ok(ring.includes("ringFillEl.style.strokeDasharray = `${ring.fraction} 1`;"), "the dasharray is the fraction over pathLength 1");
	assert.ok(ring.includes('ringFillEl.classList.remove("lvl-attn", "lvl-err");'), "stale ring levels are cleared first");
	assert.ok(ring.includes('if (ring.level === "attn") ringFillEl.classList.add("lvl-attn");'), "the attn level recolours the ring");
	assert.ok(ring.includes('else if (ring.level === "err") ringFillEl.classList.add("lvl-err");'), "the err level recolours the ring");
	assert.ok(ring.includes('ctxRingEl.setAttribute("aria-label", `Context ${ring.pctText} used${ring.level === "attn" ? ", getting low" : ring.level === "err" ? ", very low" : ""}`);'), "the ring button names its context fill");
	assert.ok(app.includes('ctxRingEl.onclick = () => openChatPanel("usage");'), "the ring opens the panel on Usage");
});

test("renderUsage builds textContent-only label/value rows, with the empty line when there are none", () => {
	const usage = segment("function renderUsage(stats)", "// Question cards");
	assert.ok(usage.includes("const rows = usageRows(stats);"), "rows come from usageRows");
	assert.ok(usage.includes('usageListEl.textContent = "";'), "the old rows are cleared first");
	assert.ok(usage.includes('p.textContent = "No usage yet for this chat.";'), "the empty-usage line is shown");
	assert.ok(usage.includes('div.className = "usage-row";'), "each row is a usage-row");
	assert.ok(usage.includes('label.className = "usage-label";') && usage.includes("label.textContent = row.label;"), "the label span is textContent only");
	assert.ok(usage.includes('value.className = "usage-value";') && usage.includes("value.textContent = row.value;"), "the value span is textContent only");
	assert.ok(!usage.includes("innerHTML"), "renderUsage never uses innerHTML");
	assert.match(css, /\.usage-row \{ display: flex; justify-content: space-between/, "usage rows lay label and value apart");
});

test("showWorking stamps the elapsed timer on the idle->busy edge only and clears it when idle", () => {
	const working = segment("function showWorking(label)", "// Footer statistics");
	assert.ok(working.includes('document.body.classList.toggle("busy", !!text);'), "the busy class still rides on the working label");
	assert.ok(working.includes('busy ? "Queue" : "Send"'), "the Send<->Queue swap is untouched");
	assert.ok(working.includes("if (busy && appState.workingSince === null) {"), "the stamp is taken only when idle->busy");
	assert.ok(working.includes("appState.workingSince = Date.now();"), "the stamp is the appState.current time");
	assert.ok(working.includes('workingElapsedEl.textContent = `· ${formatElapsed(Date.now() - appState.workingSince)}`;'), "the elapsed text is prefixed and formatted");
	assert.ok(working.includes("appState.workingTimer = setInterval(() => {"), "a 1s interval ticks the elapsed text");
	assert.ok(working.includes("if (appState.workingSince === null) return;"), "the interval callback guards a cleared stamp");
	assert.ok(working.includes("} else if (!busy) {"), "going idle takes the other branch");
	assert.ok(working.includes("appState.workingSince = null;"), "idle clears the stamp");
	assert.ok(working.includes("if (appState.workingTimer !== null) { clearInterval(appState.workingTimer); appState.workingTimer = null; }"), "idle clears the interval");
	assert.ok(working.includes('workingElapsedEl.textContent = "";'), "idle clears the elapsed text");
	assert.ok(!working.includes("appState.workingSince = Date.now()") || working.indexOf("appState.workingSince = Date.now()") < working.indexOf("} else if (!busy) {"), "label changes while busy keep the original stamp");
});

test("conversation change (the view handler) resets the timer; the open handler leaves timer/branch state alone", () => {
	const view = segment("function onViewMessage(msg)", "function onResultKind(msg)");
	assert.ok(view.includes("if (msg.conversationId !== appState.viewConvId) { appState.viewConvId = msg.conversationId; resetWorkingTimer(); }"), "a view for a new conversation resets the elapsed timer");
	const reset = segment("function resetWorkingTimer()", "function showWorking(label)");
	assert.ok(reset.includes("appState.workingSince = null;"), "the reset clears the timer stamp");
	assert.ok(reset.includes("if (appState.workingTimer !== null) { clearInterval(appState.workingTimer); appState.workingTimer = null; }"), "the reset clears the timer interval");
	assert.ok(reset.includes('workingElapsedEl.textContent = "";'), "the reset clears the elapsed text");
	const open = segment("function onOpenMessage(msg)", "function onChatsMessage(msg)");
	assert.ok(open.includes("appState.openId = msg.conversationId;"), "the handler records the new chat");
	assert.ok(!open.includes("appState.lastBranchEntryId = null"), "the open handler does not wipe the branch target the initial view just tracked");
	assert.ok(!open.includes("appState.workingSince = null"), "the open handler does not wipe the timer stamp the initial view just set");
	assert.ok(open.includes("refreshDeleteChatBtn();"), "the footer Delete visibility re-evaluates on open");
});

test("the footer Branch tracks the last per-entry-branchable entry and forks to it after the styled dialog", () => {
	const view = segment("function onViewMessage(msg)", "function onResultKind(msg)");
	const guard = '(e.kind === "pi.user" || e.kind === "pi.assistant") && Array.isArray(e.model) && e.model.length';
	// Arch E2 flip (same-strength): the scan now walks the patch store's reconstructed entries.
	assert.ok(view.includes("for (let i = (entries?.length ?? 0) - 1; i >= 0; i--) {"), "the view scans entries backwards for the last branchable one");
	assert.ok(view.includes(`if (${guard}) { appState.lastBranchEntryId = e.id; break; }`), "the footer guard mirrors the per-entry Branch guard exactly");
	assert.ok(view.includes("branchBtn.disabled = appState.lastBranchEntryId === null;"), "the footer Branch enables only with a target");
	assert.ok(app.includes(`if (${guard}) {`), "the per-entry Branch button keeps the same guard in render()");
	// PR1-3 flip: the footer Branch handler is async and asks via the styled dialog; the tracked
	// entry id is captured before the await (lastBranchEntryId may move while the dialog is open).
	const branch = segment("branchBtn.onclick = async () => {", "deleteBtn.onclick");
	assert.ok(branch.includes("if (appState.lastBranchEntryId === null) return;"), "clicking with no target is a no-op");
	assert.ok(branch.includes("const entryId = appState.lastBranchEntryId;"), "the footer Branch captures the entry id before awaiting");
	assert.ok(branch.includes('if (!(await confirmAction({ title: "Branch this chat?", body: "The new chat gets the history up to and including this message, and you switch to it. Files and folder stay shared.", confirmLabel: "Branch" }))) return;'), "the footer Branch asks via the styled dialog");
	assert.ok(branch.includes('sendMsg({ type: "chat.fork", entryId });'), "the footer Branch forks to the captured entry");
	assert.ok(app.includes('if (await confirmAction({ title: "Branch from here?", body: "The new chat gets the history up to and including this message, and you switch to it. Files and folder stay shared.", confirmLabel: "Branch" })) sendMsg({ type: "chat.fork", entryId: e.id });'), "the per-entry Branch dialog and fork message replace the native confirm");
});

test("the footer Delete mirrors the sidebar delete and refreshes wherever appState.openId/appState.mainChatId change", () => {
	const refresh = segment("function refreshDeleteChatBtn()", "branchBtn.onclick");
	assert.ok(refresh.includes("deleteBtn.hidden = !(appState.openId !== null && appState.mainChatId !== null && appState.openId !== appState.mainChatId);"), "Delete shows only for an open, non-main chat once the main chat is known");
	// PR1-3 flip: the footer Delete handler is async and asks via the styled dialog (danger),
	// capturing openId before the await; the sidebar delete asks the same dialog wording.
	const del = segment("deleteBtn.onclick = async () => {", "function saveLastChat(");
	assert.ok(del.includes("if (appState.openId === null) return;"), "Delete with no open chat is a no-op");
	assert.ok(del.includes("const id = appState.openId;"), "the footer Delete captures the open chat id before awaiting");
	assert.ok(del.includes('if (!(await confirmAction({ title: "Delete this chat?", body: "It is hidden from the sidebar. Its history is kept on the server.", confirmLabel: "Delete", danger: true }))) return;'), "the footer Delete asks via the styled dialog");
	assert.ok(del.includes('sendMsg({ type: "chat.delete", conversationId: id });'), "the footer Delete sends the sidebar delete for the captured chat");
	assert.ok(app.includes('if (!(await confirmAction({ title: "Delete this chat?", body: "It is hidden from the sidebar. Its history is kept on the server.", confirmLabel: "Delete", danger: true }))) return;'), "the sidebar delete asks the same styled dialog");
	const chats = segment("function onChatsMessage(msg)", "function onChatsWorkingMessage(msg)");
	assert.ok(chats.includes("appState.mainChatId = msg.mainId;"), "the chats handler records the main chat");
	assert.ok(chats.includes("refreshDeleteChatBtn();"), "the chats handler refreshes the footer Delete");
});

test("the Schedules tab count rides on showSchedules (Part A)", () => {
	const schedules = segment("function showSchedules(list)", 'document.getElementById("schedform").onsubmit');
	assert.ok(schedules.includes('const mine = (Array.isArray(list) ? list : []).filter((s) => String(s.chatId) === String(appState.openId));'), "the count filters schedules to the open chat");
	assert.ok(schedules.includes('if (schedCountEl) schedCountEl.textContent = mine.length ? ` (${mine.length})` : "";'), "the count span shows (N) or nothing");
});

test("reviewer fixes: shortcuts are exempt from outside-click, branch/timer reset on view conversation change (not open), rename refreshes the crumb, Delete waits for appState.mainChatId", () => {
	// checkJs CJ2 flip (same-strength): contains() args carry the Node cast (EventTarget -> Node).
	assert.ok(app.includes("!modelChipEl.contains(/** @type {Node} */ (e.target)) && !ctxRingEl.contains(/** @type {Node} */ (e.target))"), "chip/ring clicks that open the panel are not re-closed by the outside-click handler");
	assert.ok(app.includes('if (msg.conversationId !== appState.viewConvId) { appState.viewConvId = msg.conversationId; resetWorkingTimer(); }'), "elapsed resets on view conversation change");
	const open = segment("function onOpenMessage(msg)", "titleEl.textContent = msg.title;"); // PR7-5 flip: fn anchor
	assert.ok(!open.includes("appState.lastBranchEntryId = null"), "the open handler does not wipe branch state set by the preceding initial view");
	assert.ok(app.includes("appState.openId !== null && appState.mainChatId !== null && appState.openId !== appState.mainChatId"), "footer Delete stays hidden until appState.mainChatId is known");
	const renamed = segment("function onFolderRenamedMessage(msg)", "const HANDLERS");
	assert.ok(renamed.includes("if (msg.folder === appState.openFolder)"), "renaming the open chat's folder refreshes crumb/note");
});

test("the drawer and ring CSS live in the existing tokens", () => {
	assert.match(css, /#chatpanel \{ position: fixed; top: 0; right: 0;/, "the drawer is a fixed right-hand panel");
	assert.match(css, /\[hidden\] \{ display: none !important; \}/, "the hidden drawer takes no space (global [hidden] rule; narrower #chatpanel[hidden] removed 2026-12-18 FO T3)");
	assert.match(css, /\.ring-fill\.lvl-attn \{ stroke: var\(--attn\); \}/, "the attn ring level has its colour");
	assert.match(css, /\.ring-fill\.lvl-err \{ stroke: var\(--err\); \}/, "the err ring level has its colour");
});

// Card 4A (Reports PR4): the Options switches are regrouped Answers / Context & agents / Git / This browser
// (was This chat / This folder / This browser), each switch gains a visible opt-help line lifted verbatim
// from its title tooltip. PR4-3 flip: the Chat-panel push-allow row is deleted (Folder settings is the one
// home; the Git heading stays), so its tags/counts/id pins drop out. Every remaining pre-existing
// control id below was derived from the HTML before the regroup and must still appear exactly once.
test("Card 4A: four group headings in order, every control id exactly once, help spans, and #pushallow absent (PR4-3)", () => {
	const optsStart = html.indexOf('<div class="opts">');
	assert.ok(optsStart >= 0, "the options column exists");
	const opts = html.slice(optsStart, html.indexOf('<section data-chatpanel="instructions"', optsStart));
	const headings = [...opts.matchAll(/<div class="opt-title overline">([^<]+)<\/div>/g)].map((m) => m[1].replaceAll("&amp;", "&").trim());
	assert.deepEqual(headings, ["Answers", "Context & agents", "Git", "This browser"], "the four Card 4A headings in order (old This chat/This folder groups gone from Options)");
	// Group membership, sliced between headings.
	const group = (from: string, to?: string) => opts.slice(opts.indexOf(from), to ? opts.indexOf(to) : undefined);
	const answers = group("Answers", "Context &amp; agents");
	for (const id of ["review", "reviewer", "chatmodel", "thinkingchat", "keepgoing", "keepmax"]) assert.ok(answers.includes(`id="${id}"`), `#${id} in Answers`);
	const context = group("Context &amp; agents", "Git");
	// BCUI-1 flip: the four Fold-context protection rows (bcprotected/bclatest/bckeeprecent/bcturnaligned)
	// joined Context & agents after the Fold context switch.
	for (const id of ["billioncontext", "bcprotected", "bclatest", "bckeeprecent", "bcturnaligned", "delegates"]) assert.ok(context.includes(`id="${id}"`), `#${id} in Context & agents`);
	const git = group("Git", "This browser");
	assert.ok(!git.includes('id="pushallow"'), "#pushallow is gone from Git (PR4-3: Folder settings only)");
	const browser = group("This browser");
	// FLIP (conversation mode): #readaloud left This browser with the checkbox — auto-read now rides on
	// #convo in the composer bar, so notify is the only browser switch left and the counts below drop 10→9.
	for (const id of ["notify"]) assert.ok(browser.includes(`id="${id}"`), `#${id} in This browser`);
	assert.ok(!browser.includes('id="readaloud"'), "#readaloud is gone from This browser (conversation mode replaced it)");
	// Every control id exactly once in the whole shell (list derived from the pre-Card-4A HTML, minus #readaloud and, per PR4-3, #pushallow/#pushallowlabel).
	for (const id of ["review", "reviewer", "chatmodel", "thinkingchat", "keepgoing", "keepmax", "billioncontext", "bcprotected", "bclatest", "bckeeprecent", "bcturnaligned", "delegates", "notify"]) {
		assert.equal([...html.matchAll(new RegExp(`id="${id}"`, "g"))].length, 1, `#${id} appears exactly once`);
	}
	// One visible help line per switch, text verbatim from that switch's title tooltip.
	const labels = [...opts.matchAll(/<label class="opt[^"]*"[^>]*title="([^"]*)"[^>]*>([\s\S]*?)<\/label>/g)];
	assert.equal(labels.length, 13, "all thirteen switch rows carry a title tooltip (9 pre-BCUI-1 + 4 protection rows)");
	for (const [, title, inner] of labels) {
		assert.ok(inner.includes(`<span class="opt-help">${title}</span>`), `help span repeats the tooltip verbatim: ${title.slice(0, 40)}...`);
	}
	assert.equal([...opts.matchAll(/<span class="opt-help">/g)].length, 13, "exactly one opt-help span per switch");
	// PR4-3: the Chat-panel Pushes row is gone (Folder settings #wspushallow is the one home), so no
	// lock tag remains for applyUnlock to toggle.
	assert.ok(!html.includes('id="pushallow"'), "#pushallow is absent from index.html");
	assert.ok(!html.includes("pushallowlocktag"), "the pushallow lock tag is absent from index.html");
	assert.ok(!app.includes("pushAllowBox"), "pushAllowBox wiring is absent from app.js");
	const unlock = segment("function applyUnlock()", "setInterval");
	assert.ok(!unlock.includes("pushAllowLockTag"), "applyUnlock no longer reads a pushallow lock tag");
	assert.match(css, /#chatpanel \.opt \{ display: flex; flex-wrap: wrap;/, ".opt wraps so the help line can take its own row");
	assert.match(css, /#chatpanel \.opt-help \{ flex-basis: 100%;/, "the help line spans the full row");
	assert.doesNotMatch(css, /#chatpanel \.tag/, "tag chips are gone with the push-allow row (2026-12-18 FO T3; styling for a removed feature)");
});

test("opening the chat panel closes the phone chats drawer (Phase 7 Card 7B mutual exclusion)", () => {
	assert.match(app, /function openChatPanel\(tab = "options"\) \{\s*closeChatsDrawer\(false\);/, "openChatPanel closes the chats drawer first so the two drawers never stack");
});
