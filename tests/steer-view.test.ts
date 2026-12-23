// SQ3: pure browser helpers for the queued-message cards, plus statics tying the pieces together
// (the render path, the container, and the server's PUBLIC_FILES allow-list).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { queuedLabel, queuedPreview, queuedCards, queuedDeleteMessage, queuedSteerNowMessage, queuedDeliverNowMessage, restoredComposerValue, QUEUED_PREVIEW_MAX, QUEUED_STEER_LABEL, QUEUED_FOLLOWUP_LABEL, QUEUED_DELEGATE_REPORT_LABEL, QUEUED_DELEGATE_HELD_LABEL } from "../public/views/steer-view.js";

test("queuedLabel distinguishes steer from followUp and rejects unknown kinds", () => {
	assert.equal(queuedLabel("steer"), QUEUED_STEER_LABEL);
	assert.equal(QUEUED_STEER_LABEL, "Queued — will join after the current step");
	assert.equal(queuedLabel("followUp"), QUEUED_FOLLOWUP_LABEL);
	assert.equal(QUEUED_FOLLOWUP_LABEL, "Queued — will run after the current answer");
	assert.equal(queuedLabel("write"), null);
	assert.equal(queuedLabel("STEER"), null);
	assert.equal(queuedLabel(undefined), null);
	assert.equal(queuedLabel(42), null);
});

test("queuedPreview truncates long text and rejects empty/non-string text", () => {
	assert.equal(queuedPreview("short"), "short");
	const long = "x".repeat(QUEUED_PREVIEW_MAX + 50);
	const preview = queuedPreview(long);
	assert.equal(preview.length, QUEUED_PREVIEW_MAX);
	assert.ok(preview.endsWith("…"));
	assert.equal(queuedPreview(""), null);
	assert.equal(queuedPreview(42), null);
	assert.equal(queuedPreview(undefined), null);
	// Text is data, never HTML: markup survives verbatim to be set via textContent by the caller.
	assert.equal(queuedPreview("<b>hi</b>"), "<b>hi</b>");
	assert.equal(queuedPreview("line one\nline two\n  line three"), "line one line two line three", "multi-line text collapses to the one-line queued card");
});

test("queuedCards normalises server items and drops odd shapes, preserving order", () => {
	assert.deepEqual(queuedCards(null), []);
	assert.deepEqual(queuedCards(undefined), []);
	assert.deepEqual(queuedCards("nope"), []);
	assert.deepEqual(
		queuedCards([
			{ kind: "steer", text: "Also mention the weather" },
			null,
			"junk",
			{ kind: "write", text: "display only" },
			{ kind: "followUp", text: 42 },
			{ kind: "followUp", text: "" },
			{ kind: "followUp", text: "And mention stairs" },
		]),
		[
			{ label: QUEUED_STEER_LABEL, text: "Also mention the weather", kind: "steer" },
			{ label: QUEUED_FOLLOWUP_LABEL, text: "And mention stairs", kind: "followUp" },
		],
	);
});

// A background delegate's report: distinct label saying the agent receives it after the current
// answer, and NO submission id even if the wire item carried one — renderQueued only shows the
// Delete button for a card with an id, so a report cannot be withdrawn from its card.
test("queuedCards labels a delegate report distinctly and never gives it a Delete id", () => {
	assert.equal(QUEUED_DELEGATE_REPORT_LABEL, "Subagent response queued — the agent receives it after the current step");
	assert.deepEqual(
		queuedCards([
			{ kind: "followUp", text: "[Background subagent researcher finished] Run run-t1.\n\nANSWER", id: 31, delegateReport: true },
			{ kind: "followUp", text: "ordinary, id kept", id: 32, delegateReport: false },
			{ kind: "steer", text: "truthy non-boolean tag ignored, id kept", id: 33, delegateReport: "yes" },
		]),
		[
			{ label: QUEUED_DELEGATE_REPORT_LABEL, text: "[Background subagent researcher finished] Run run-t1. ANSWER", kind: "followUp" },
			{ label: QUEUED_FOLLOWUP_LABEL, text: "ordinary, id kept", kind: "followUp", id: 32 },
			{ label: QUEUED_STEER_LABEL, text: "truthy non-boolean tag ignored, id kept", kind: "steer", id: 33 },
		],
	);
});

// Bug E: a delegate report held behind an explicit Stop carries held:true (and the held label, since no
// run is coming to receive it after a step) and no id; held on a user item or a non-boolean held is ignored.
test("queuedCards marks only a held delegate report held, with the held label and no id", () => {
	assert.equal(QUEUED_DELEGATE_HELD_LABEL, "Subagent response held — you stopped the run; deliver it when ready");
	assert.deepEqual(
		queuedCards([
			{ kind: "steer", text: "held report", id: 41, delegateReport: true, held: true },
			{ kind: "steer", text: "user held flag ignored", id: 42, held: true },
			{ kind: "followUp", text: "non-boolean held ignored", delegateReport: true, held: "yes" },
			{ kind: "followUp", text: "unheld delegate", delegateReport: true },
		]),
		[
			{ label: QUEUED_DELEGATE_HELD_LABEL, text: "held report", kind: "steer", held: true },
			{ label: QUEUED_STEER_LABEL, text: "user held flag ignored", kind: "steer", id: 42 },
			{ label: QUEUED_DELEGATE_REPORT_LABEL, text: "non-boolean held ignored", kind: "followUp" },
			{ label: QUEUED_DELEGATE_REPORT_LABEL, text: "unheld delegate", kind: "followUp" },
		],
	);
});

test("queuedDeliverNowMessage builds the chat-scoped queued-deliver-now message only for a held card", () => {
	const held = queuedCards([{ kind: "steer", text: "held report", delegateReport: true, held: true }])[0];
	assert.deepEqual(queuedDeliverNowMessage(held), { type: "chat.queued-deliver-now" });
	const unheld = queuedCards([{ kind: "followUp", text: "unheld delegate", delegateReport: true }])[0];
	assert.equal(queuedDeliverNowMessage(unheld), null);
	const user = queuedCards([{ kind: "steer", text: "ordinary", id: 43 }])[0];
	assert.equal(queuedDeliverNowMessage(user), null);
	assert.equal(queuedDeliverNowMessage(null), null);
	assert.equal(queuedDeliverNowMessage(undefined), null);
	assert.equal(queuedDeliverNowMessage({ held: "yes" }), null);
});

test("queuedCards carries a valid submission id through and drops invalid ones", () => {
	assert.deepEqual(
		queuedCards([
			{ kind: "steer", text: "with id", id: 13 },
			{ kind: "followUp", text: "string id", id: "13" },
			{ kind: "followUp", text: "zero id", id: 0 },
			{ kind: "followUp", text: "negative id", id: -3 },
			{ kind: "followUp", text: "fractional id", id: 1.5 },
			{ kind: "followUp", text: "no id" },
		]),
		[
			{ label: QUEUED_STEER_LABEL, text: "with id", kind: "steer", id: 13 },
			{ label: QUEUED_FOLLOWUP_LABEL, text: "string id", kind: "followUp" },
			{ label: QUEUED_FOLLOWUP_LABEL, text: "zero id", kind: "followUp" },
			{ label: QUEUED_FOLLOWUP_LABEL, text: "negative id", kind: "followUp" },
			{ label: QUEUED_FOLLOWUP_LABEL, text: "fractional id", kind: "followUp" },
			{ label: QUEUED_FOLLOWUP_LABEL, text: "no id", kind: "followUp" },
		],
	);
});

test("queuedDeleteMessage builds the queued-delete WS message only for a valid submission id", () => {
	assert.deepEqual(queuedDeleteMessage(13), { type: "chat.queued-delete", id: 13 });
	assert.equal(queuedDeleteMessage(undefined), null);
	assert.equal(queuedDeleteMessage(null), null);
	assert.equal(queuedDeleteMessage("13"), null);
	assert.equal(queuedDeleteMessage(0), null);
	assert.equal(queuedDeleteMessage(-1), null);
	assert.equal(queuedDeleteMessage(1.5), null);
	assert.equal(queuedDeleteMessage(Number.NaN), null);
});

test("queuedSteerNowMessage builds the queued-steer-now WS message only for a valid submission id", () => {
	assert.deepEqual(queuedSteerNowMessage(13), { type: "chat.queued-steer-now", id: 13 });
	assert.equal(queuedSteerNowMessage(undefined), null);
	assert.equal(queuedSteerNowMessage(null), null);
	assert.equal(queuedSteerNowMessage("13"), null);
	assert.equal(queuedSteerNowMessage(0), null);
	assert.equal(queuedSteerNowMessage(-1), null);
	assert.equal(queuedSteerNowMessage(1.5), null);
	assert.equal(queuedSteerNowMessage(Number.NaN), null);
});

// Card 2D (bug 12): a failed steer-now resubmit returns the full withdrawn text in the error's
// restoreText; restoredComposerValue merges it back into the composer above anything typed since,
// without clobbering the current typing. Garbage in is treated as "" and never throws.
test("restoredComposerValue merges the restored text above current typing without clobbering it", () => {
	// Empty (or whitespace-only) composer: the restored text is the whole value.
	assert.equal(restoredComposerValue("", "restored steer"), "restored steer");
	assert.equal(restoredComposerValue("   \n  ", "restored steer"), "restored steer");
	// Non-empty composer: restored text first, then the current typing verbatim.
	assert.equal(restoredComposerValue("new typing", "restored steer"), "restored steer\n\nnew typing");
	assert.equal(restoredComposerValue("line one\nline two  ", "restored"), "restored\n\nline one\nline two  ");
	// Empty restored text leaves the composer unchanged.
	assert.equal(restoredComposerValue("new typing", ""), "new typing");
	assert.equal(restoredComposerValue("", ""), "");
	assert.equal(restoredComposerValue("   ", ""), "   ");
	// Non-string inputs are treated as "": a non-string current takes the restored text alone, and a
	// non-string restored text leaves a string current untouched.
	assert.equal(restoredComposerValue(null, "restored"), "restored");
	assert.equal(restoredComposerValue(undefined, "restored"), "restored");
	assert.equal(restoredComposerValue(42, "restored"), "restored");
	assert.equal(restoredComposerValue({ value: "x" }, "restored"), "restored");
	assert.equal(restoredComposerValue("typing", null), "typing");
	assert.equal(restoredComposerValue("typing", undefined), "typing");
	assert.equal(restoredComposerValue("typing", 42), "typing");
	assert.equal(restoredComposerValue(null, null), "");
	assert.equal(restoredComposerValue(undefined, undefined), "");
});

test("the queued card is rendered from msg.queued, has a container + CSS, and is served (SQ3 statics)", () => {
	const root = join(import.meta.dirname, "..");
	const app = readFileSync(join(root, "public", "app.js"), "utf8");
	assert.match(app, /queuedCards\(queued\)/, "renderQueued uses the pure helper");
	assert.match(app, /msg\.queued/, "the view handler feeds msg.queued into the card");
	assert.match(app, /queued-card/, "cards use the queued-card class");
	// PR7-2 flip (same-strength): view modules moved to public/views/; app.js spec is ./views/<name>.js.
	assert.match(app, /views\/steer-view\.js/, "app.js imports the helper module");
	const html = readFileSync(join(root, "public", "index.html"), "utf8");
	const css = readFileSync(join(root, "public", "app.css"), "utf8");
	assert.match(html, /id="queued"/, "the queued container exists above the composer");
	assert.match(css, /\.queued-card/, "queued card CSS exists");
	const server = readFileSync(join(root, "src", "server.ts"), "utf8");
	const handlersChat = readFileSync(join(root, "src", "ws", "handlers-chat.ts"), "utf8");
	// F1 flip: union-carries pins read shared/protocol.ts; handler pins below stay on src/server.ts.
	// PR2-2 flip: queued-delete handler moved to src/ws/handlers-chat.ts (ctx/socket receivers).
	const protocol = readFileSync(join(root, "shared", "protocol.ts"), "utf8");
	// BUG-E2 flip: the payload now sends `queued: viewQueuedMessages(conv, value.docs)` (helper merges the synthetic parked-reporter held card; server-derived queued items unchanged).
	assert.match(server, /queued: viewQueuedMessages\(conv, value\.docs\)/, "the server sends server-derived queued items on view");
	// PR7-1 flip: PUBLIC_FILES is built from disk at startup; served-ness is pinned behaviourally in tests/static-files.test.ts (same-strength central coverage).
	// Deleting a queued message: the card's Delete button sends queued-delete, and the server withdraws
	// exactly that submission of the open chat (scoped, and only while it is still queued there).
	assert.match(app, /queuedDeleteMessage\(card\.id\)/, "renderQueued builds the delete message from the card's submission id");
	assert.match(app, /queued-delete/, "the Delete button uses the queued-delete class");
	assert.match(app, /Delete this queued message/, "the Delete button is labelled for assistive tech");
	assert.match(protocol, /type: "chat\.queued-delete"/, "the WS union carries queued-delete");
	assert.match(handlersChat, /abortSubmission\(msg\.id as unknown as SubmissionId, context, socket\.active\.id\)/, "the server withdraws the submission scoped to the open chat");
	assert.match(handlersChat, /q\.id === msg\.id/, "only a still-queued id of the open chat is deleted");
	assert.match(css, /\.btn-sm \{/, "queued delete button is sized by the shared .btn-sm rule (queued-trio rule deleted in PR8-1)");
});

test("queued preview/cards strip the [Voice] marker for display only (S1a)", () => {
	assert.equal(queuedPreview("[Voice]\nhello there"), "hello there");
	assert.equal(queuedPreview("[Voice]\n"), null, "a marker-only spoken text previews as nothing");
	assert.equal(queuedPreview("plain [Voice]\nnot leading"), "plain [Voice] not leading", "only a leading marker line is stripped; queued previews are one line");
	const cards = queuedCards([{ kind: "steer", text: "[Voice]\nspoken steer", id: 9 }]);
	assert.equal(cards.length, 1);
	assert.equal(cards[0].text, "spoken steer");
	assert.equal(cards[0].id, 9, "the card keeps its submission id (the server resubmits the full text)");
	assert.equal(queuedCards([{ kind: "followUp", text: "[Voice]\n" }]).length, 0, "a marker-only card is dropped");
});

test("restoredComposerValue strips the [Voice] marker from restored text (S1a)", () => {
	assert.equal(restoredComposerValue("", "[Voice]\nspoken words"), "spoken words");
	assert.equal(restoredComposerValue("typing since", "[Voice]\nspoken words"), "spoken words\n\ntyping since");
	assert.equal(restoredComposerValue("typing since", "[Voice]\n"), "typing since", "a marker-only restore leaves the composer unchanged");
});
