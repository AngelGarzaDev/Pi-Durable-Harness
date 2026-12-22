// Needs-you dock (Phase 3, Card 3B part 1): static pins on the page shell,
// the column CSS, and the client wiring. Behaviour of the pure helpers lives in dock-view.test.ts.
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

test("the dock wraps pushes, questions, queued and subagents above the composer, notice and working outside it", () => {
	assert.match(html, /<div id="dock" hidden>/, "the dock starts hidden");
	const order = ['id="notice"', 'id="working"', 'id="dock"', 'id="dockhead"', 'id="pushes"', 'id="questions"', 'id="queued"', 'id="subagents"', '<form id="f"'].map((s) => html.indexOf(s));
	assert.ok(order.every((n) => n >= 0), "notice, working, dock, its strips and the composer all exist");
	assert.deepEqual([...order].sort((a, b) => a - b), order, "they are in transcript-to-composer order");
	const dock = html.slice(html.indexOf('<div id="dock"'), html.indexOf('<form id="f"'));
	assert.ok(!dock.includes('id="notice"') && !dock.includes('id="working"'), "notice and working are not inside the dock");
	assert.match(dock, /<div id="subagents" hidden>/, "the subagents strip keeps its own hidden state inside the dock");
});

test("the column width rides on the dock, not on the strips it wraps", () => {
	assert.ok(css.includes("#notice, #working, #dock, form.bar, #actions"), "desktop and mobile selectors carry #dock");
	assert.ok(!css.includes("#questions, #queued, #subagents"), "the old strip selector is gone");
	assert.match(css, /\.dock-head \{/, "dock heading style exists");
	assert.match(css, /#pushes:empty/, "an empty pushes strip takes no space");
	assert.doesNotMatch(css, /\.chip\[aria-pressed="true"\]/, "no pressed-chip rule remains");
	assert.ok(!css.includes(".chips"), "no .chips rules remain");
});

test("renderPushes renders into #pushes, never into #questions", () => {
		// PR7-3 flip (same-strength): declaration moved app.js -> state.js; assert reads state.js text.
	assert.ok(stateJs.includes('const pushesEl = document.getElementById("pushes");'), "pushesEl reads #pushes (state.js)");
	const pushes = segment("function renderPushes(", "// Shows the given notifications");
	assert.ok(pushes.includes('pushesEl.querySelectorAll(".push-card")'), "push cleanup reads #pushes");
	assert.ok(pushes.includes("pushesEl.prepend(card)"), "push cards are prepended into #pushes");
	assert.ok(!pushes.includes("questionsEl"), "renderPushes never touches #questions");
	assert.ok(app.includes("Change it in Folder settings."), "the push-card Allow-always title points at Folder settings (PR4-3)");
	assert.ok(!app.includes("Change it in the Chat panel (Options tab: Pushes without asking)"), "the old Chat-panel push-card wording is gone (PR4-3)");
	assert.ok(!app.includes("questionsEl.prepend"), "no client code renders pushes into #questions");
});

test("renderQuestions cleanup stays scoped to #questions, so it cannot remove push cards", () => {
	const questions = segment("function renderQuestions(", "// Needs-you dock heading");
	assert.ok(questions.includes('questionsEl.querySelectorAll(".question:not(.push-card)")'), "question cleanup only selects inside #questions");
});

test("renderDock heads the dock with the waiting count and hides it when all four strips are empty", () => {
	// PR7-2 flip (same-strength): view modules moved to public/views/; app.js spec is ./views/<name>.js.
	assert.ok(app.includes('import { waitingCount, dockHeaderText } from "./views/dock-view.js";'), "app.js imports the dock helpers");
	const dock = segment("function renderDock(questions, pushes, queued, subagents)", "// Auto-scroll:");
	assert.ok(dock.includes("dockHeaderText(waitingCount({ questions, pushes }))"), "the header counts questions + pushes only");
	assert.ok(dock.includes("dockheadEl.hidden = header === null"), "the heading hides when nothing waits");
	assert.ok(dock.includes("dockEl.hidden = ![questions, pushes, queued, subagents].some("), "the dock hides unless a strip has content");
});

test("the view handler renders the dock after the four strips", () => {
	// PR7-5 flip (same-strength): dispatch is HANDLERS + named handler fns now; anchors are fn names.
	const view = segment("function onViewMessage(msg)", "function onResultKind(msg)");
	// Card 4F deliberate flip: the strip render now also takes msg.delegateCounts (second arg).
	const order = ["renderQuestions(appState.lastQuestions)", "renderPushes(appState.lastPushes)", "renderQueued(appState.lastQueued)", "renderSubagents(msg.subagents ?? [], msg.delegateCounts)", "renderDock(appState.lastQuestions, appState.lastPushes, appState.lastQueued, msg.subagents ?? [])"].map((s) => view.indexOf(s));
	assert.ok(order.every((n) => n >= 0), "all four strip renders and renderDock are in the view branch");
	assert.deepEqual([...order].sort((a, b) => a - b), order, "renderDock runs last, after the strips it summarizes");
});

test("a queued appState.follow-up card gets Steer now beside Delete, wired to queued-steer-now by id", () => {
	const queued = segment("function renderQueued(", "function renderQuestions(");
	assert.ok(queued.includes('card.kind === "followUp" ? queuedSteerNowMessage(card.id) : null'), "Steer now is offered appState.follow-ups only, by server id");
	assert.ok(queued.includes('steerBtn.textContent = "Steer now"'), "the button reads Steer now");
	assert.ok(queued.includes('steerBtn.textContent = "Steering…"'), "clicking it confirms with Steering…");
	assert.ok(queued.includes("sendMsg(steerNowMsg)"), "clicking it sends the queued-steer-now message");
	// PR8-1: the queued-trio rule (byte-identical to .btn-sm) is deleted; Steer now styling comes from .btn-sm.
	assert.match(css, /^\.btn-sm \{ padding: \.2rem \.55rem; font-size: var\(--fs-sm\); \}/m, "the Steer now button styling comes from .btn-sm");
	assert.doesNotMatch(css, /\.queued-steer-now, \.queued-deliver-now \{/, "the queued-trio rule is gone");
});

test("a held delegate card gets Deliver now first in the row, wired to queued-deliver-now with no id", () => {
	const queued = segment("function renderQueued(", "function renderQuestions(");
	assert.ok(queued.includes("queuedDeliverNowMessage(card)"), "Deliver now is offered only for a held card, via the pure helper");
	assert.ok(queued.includes('"Deliver now"'), "the button reads Deliver now");
	assert.ok(queued.includes('"Delivering…"'), "clicking it confirms with Delivering…");
	assert.ok(queued.includes("sendMsg(deliverMsg)"), "clicking it sends the queued-deliver-now message");
	const deliverAppend = queued.indexOf("row.appendChild(deliverNow)");
	assert.ok(deliverAppend >= 0 && deliverAppend < queued.indexOf("row.appendChild(steerNow)"), "Deliver now is appended first in the actions row");
	assert.match(css, /^\.btn-sm \{ padding: \.2rem \.55rem; font-size: var\(--fs-sm\); \}/m, "the Deliver now button styling comes from .btn-sm (PR8-1)");
});

test("question options carry 1-3 key prefixes and a guarded digit handler answers the first unanswered card", () => {
	const questions = segment("function renderQuestions(", "// Needs-you dock heading");
	assert.ok(questions.includes('"1 · "'), "option buttons are prefixed with their number key");
	const keys = segment('document.addEventListener("keydown"', "// Needs-you dock heading");
	assert.ok(keys.includes("optionForKey(live.question, e.key)"), "the handler validates through optionForKey");
	assert.ok(keys.includes("e.metaKey || e.ctrlKey || e.altKey || e.repeat"), "modifier and repeat keys never answer");
	assert.ok(keys.includes('target.closest("input, textarea, select, [contenteditable]")'), "typing in any editable field never answers");
	assert.ok(keys.includes('document.querySelector("dialog[open]")'), "an open dialog (Settings/folder) never answers a hidden question");
	assert.ok(keys.includes("button.click()"), "a valid key clicks the matching option button");
});

test("the composer Send button becomes Queue while busy", () => {
	assert.ok(html.includes('<span id="sendlabel">Send</span>'), "the send button carries its label span");
	// The #composerhint span (idle "Enter to send…" and busy "Enter queues…" texts) was removed
	// at the owner's request (2026-12-14); the Send<->Queue swap below is unchanged.
	assert.ok(!html.includes('id="composerhint"'), "the composerhint span is gone");
	assert.ok(app.includes('busy ? "Queue" : "Send"'), "showWorking swaps the label with body.busy");
	assert.ok(!app.includes('"Enter queues · Steer joins after the appState.current step"') && !app.includes('getElementById("composerhint")'), "no busy hint is written");
	assert.match(css, /body\.busy #send \{ width: auto/, "busy Queue is a labelled wide button, idle Send stays round");
	assert.match(css, /#sendlabel \{ display: none; \}/, "the label is hidden on the idle round button");
});

test("composer quick chips are gone; the panel switches still sync and send", () => {
	assert.ok(!app.includes("reviewChip"), "no reviewChip wiring remains");
	assert.ok(!app.includes("keepGoingChip"), "no keepGoingChip wiring remains");
	assert.ok(!app.includes("delegatesChip"), "no delegatesChip wiring remains");
	const review = segment("function showReview(r)", "// Chat options popover");
	assert.ok(review.includes("reviewBox.checked = !!r?.on;"), "showReview still assigns #review");
	assert.ok(review.includes("reviewerSelect.value ="), "showReview still assigns the reviewer select");
	const keepGoing = segment("function showKeepGoing(k)", "// Internet is folder-level");
	assert.ok(keepGoing.includes("keepBox.checked = !!k?.on;"), "showKeepGoing still assigns #keepgoing");
	assert.ok(keepGoing.includes("keepMax.value = String(k?.maxContinues ?? 1);"), "showKeepGoing still assigns the cap select");
	assert.ok(segment("function showDelegates(on)", "function showKeepGoing").includes("delegatesBox.checked = on !== false;"), "showDelegates still assigns #delegates");
	// GUI audit flip (same strength): toggles capture the new value, revert on failure, and report transport errors (no silent catch).
	assert.ok(app.includes('reviewBox.onchange = () => { const on = reviewBox.checked; const seq = nextToggleSaveSeq("review"); void wsRequester.request({ type: "settings.review", on }).catch((err) => { if (toggleSaveIsCurrent("review", seq) && reviewBox.checked === on) reviewBox.checked = !on; reportSaveError(err); }); };'), "#review onchange still sends review (and reverts on failure, sequence-guarded)");
	assert.ok(app.includes('void wsRequester.request({ type: "settings.review", reviewerModel: modelId, reviewerProvider: provider }).catch(reportSaveError);'), "reviewer onchange still sends review");
	assert.ok(app.includes('keepBox.onchange = () => { const on = keepBox.checked; const seq = nextToggleSaveSeq("keep-going"); void wsRequester.request({ type: "settings.keep-going", on }).catch((err) => { if (toggleSaveIsCurrent("keep-going", seq) && keepBox.checked === on) keepBox.checked = !on; reportSaveError(err); }); };'), "#keepgoing onchange still sends keepgoing (and reverts on failure, sequence-guarded)");
	assert.ok(app.includes('void wsRequester.request({ type: "settings.keep-going", maxContinues: Number(keepMax.value) }).catch(reportSaveError);'), "#keepmax onchange still sends keepgoing");
	assert.ok(app.includes('delegatesBox.onchange = () => { const on = delegatesBox.checked; const seq = nextToggleSaveSeq("delegates"); void wsRequester.request({ type: "settings.delegates", on }).catch((err) => { if (toggleSaveIsCurrent("delegates", seq) && delegatesBox.checked === on) delegatesBox.checked = !on; reportSaveError(err); }); };'), "#delegates onchange still sends delegates (and reverts on failure, sequence-guarded)");
});

test("PR3-1: dock roots and buttons carry the additive card/btn parts", () => {
	const pushes = segment("function renderPushes(", "// Shows the given notifications");
	assert.ok(pushes.includes('card.className = "question push-card card-push needs-you"'), "push roots keep the legacy tokens and gain card-push + needs-you");
	assert.ok(pushes.includes('b.className = approve ? "btn btn-primary" : "btn btn-danger"'), "push choice buttons are btn-primary when approve, btn-danger otherwise");
	const queued = segment("function renderQueued(", "function renderQuestions(");
	assert.ok(queued.includes('box.className = "question queued-card card-queued kind-you"'), "queued roots keep the legacy tokens and gain card-queued + kind-you");
	assert.ok(queued.includes('deliverBtn.className = "btn btn-sm queued-deliver-now btn-primary"'), "Deliver now keeps queued-deliver-now between the btn parts");
	assert.ok(queued.includes('steerBtn.className = "btn btn-sm queued-steer-now"'), "Steer now keeps queued-steer-now behind the btn parts");
	assert.ok(queued.includes('delBtn.className = "btn btn-sm queued-delete btn-danger"'), "Delete keeps queued-delete between the btn parts");
	const questions = segment("function renderQuestions(", "// Needs-you dock heading");
	assert.ok(questions.includes('card.className = "question card-question needs-you"'), "question roots keep question and gain card-question + needs-you");
	assert.ok(questions.includes('send.className = "btn btn-primary"'), "Send answer is a primary btn");
	assert.ok(questions.includes('b.className = "btn option"'), "question options are btn option");
});
