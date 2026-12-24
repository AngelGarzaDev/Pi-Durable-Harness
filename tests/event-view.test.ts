import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { COMPACTION_KIND, foldBandText, pillFor, pillLabel } from "../public/views/event-view.js";
import { reviewLine } from "../public/views/review-view.js";
import { keepGoingLine } from "../public/views/keep-going-view.js";
import { turnLimitLine } from "../public/views/turn-limit-view.js";
import { billionContextLine } from "../public/views/billion-context-view.js";

test("pillLabel maps known kinds and never returns its input", () => {
	assert.equal(pillLabel("pi.compaction"), "Older history folded");
	assert.equal(pillLabel("answer-review"), "Review");
	assert.equal(pillLabel("keep-going-stop"), "Keep going");
	assert.equal(pillLabel("turn-limit-check"), "Turn limit");
	assert.equal(pillLabel("bc.fold"), "Older history folded");
	assert.equal(pillLabel("bc.unfold"), "History unfolded");
	assert.equal(pillLabel("pi.something-else"), "System event");
	assert.equal(pillLabel("constructor"), "System event");
	assert.equal(pillLabel("model-error"), "Model error");
	for (const kind of ["pi.compaction", "answer-review", "keep-going-stop", "turn-limit-check", "bc.fold", "bc.unfold", "pi.something-else", "totally.unknown", "model-error"]) {
		assert.notEqual(pillLabel(kind), kind);
	}
});

test("a review pill carries the review line as its detail", () => {
	const pass = { kind: "answer-review", data: { verdict: "pass", notes: "" } };
	assert.deepEqual(pillFor(pass), { tone: "ok", kind: "event", text: "Review passed", detail: reviewLine(pass) });
	assert.equal(pillFor(pass).detail, "Review: PASS. The reviewer accepted the answer.");

	const fail = { kind: "answer-review", data: { verdict: "fail", notes: "needs work" } };
	assert.deepEqual(pillFor(fail), { tone: "fail", kind: "event", text: "Review failed — answer sent back", detail: reviewLine(fail) });
	assert.equal(pillFor(fail).detail, "Review: FAIL. The answer was sent back once.\nneeds work");

	for (const entry of [{ kind: "answer-review", data: { verdict: "error", notes: "boom" } }, { kind: "answer-review", data: {} }]) {
		assert.deepEqual(pillFor(entry), { tone: "muted", kind: "event", text: "Review could not run", detail: reviewLine(entry) });
	}
});

test("a keep-going pill carries the keep-going line as its detail", () => {
	const entry = { kind: "keep-going-stop", data: { reason: "cap" } };
	assert.deepEqual(pillFor(entry), { tone: "muted", kind: "event", text: "Keep going stopped", detail: keepGoingLine(entry) });
	assert.equal(pillFor(entry).detail, "Keep going stopped: the limit was reached. Send a message to continue.");
});

test("a turn-limit pill distinguishes stopped, superseded and continuing verdicts", () => {
	const stuck = { kind: "turn-limit-check", data: { verdict: "stuck", reason: "same error three times." } };
	assert.deepEqual(pillFor(stuck), { tone: "fail", kind: "event", text: "Stopped at the turn limit", detail: turnLimitLine(stuck) });

	for (const verdict of ["deterministic", "cap", "error"]) {
		const entry = { kind: "turn-limit-check", data: { verdict, continues: 5, maxContinues: 5 } };
		assert.deepEqual(pillFor(entry), { tone: "fail", kind: "event", text: "Stopped at the turn limit", detail: turnLimitLine(entry) });
	}

	const superseded = { kind: "turn-limit-check", data: { verdict: "superseded", continues: 1, maxContinues: 5 } };
	assert.deepEqual(pillFor(superseded), { tone: "muted", kind: "event", text: "Turn limit check finished", detail: turnLimitLine(superseded) });

	for (const verdict of ["progressing", "finish"]) {
		const entry = { kind: "turn-limit-check", data: { verdict, continues: 2, maxContinues: 5 } };
		assert.deepEqual(pillFor(entry), { tone: "muted", kind: "event", text: "Turn limit reached — continuing", detail: turnLimitLine(entry) });
	}
});

test("a fold pill counts refs and a compaction pill uses its summary", () => {
	const fold = { kind: "bc.fold", data: { startRef: "m00003", endRef: "m00005", refs: ["m00003", "m00004", "m00005"], summary: "SUMMARY-TEXT" } };
	assert.deepEqual(pillFor(fold), { tone: "muted", kind: "fold", text: { head: "History folded", meta: "m00003–m00005 · 3 entries" }, detail: billionContextLine(fold) });

	const one = { kind: "bc.fold", data: { startRef: "m00007", endRef: "m00007", refs: ["m00007"], summary: "s" } };
	assert.deepEqual(pillFor(one), { tone: "muted", kind: "fold", text: { head: "History folded", meta: "m00007 · 1 entry" }, detail: billionContextLine(one) });

	const noRefs = { kind: "bc.fold", data: { summary: "s" } };
	assert.deepEqual(pillFor(noRefs).text, { head: "History folded", meta: "" });

	const unfold = { kind: "bc.unfold", data: { fold: "e1", refs: ["m00003", "m00004"] } };
	assert.deepEqual(pillFor(unfold), { tone: "muted", kind: "fold", text: "History unfolded", detail: billionContextLine(unfold) });

	assert.equal(COMPACTION_KIND, "pi.compaction");
	assert.deepEqual(pillFor({ kind: COMPACTION_KIND, data: { summary: "earlier turns, condensed" } }), { tone: "muted", kind: "fold", text: { head: "History folded", meta: "" }, detail: "earlier turns, condensed" });
	assert.deepEqual(pillFor({ kind: "pi.compaction", data: {} }), { tone: "muted", kind: "fold", text: { head: "History folded", meta: "" }, detail: null });
	assert.deepEqual(pillFor({ kind: "pi.compaction", data: { summary: 42 } }), { tone: "muted", kind: "fold", text: { head: "History folded", meta: "" }, detail: null });
});

test("an unknown kind without model messages is a generic pill, never the raw kind", () => {
	for (const kind of ["pi.explode", "some.internal.event"]) {
		const pill = pillFor({ kind, data: {} });
		assert.deepEqual(pill, { tone: "muted", kind: "event", text: "System event", detail: null });
		assert.notEqual(pill.text, kind);
	}
	assert.deepEqual(pillFor({ kind: "pi.mystery", model: [] }), { tone: "muted", kind: "event", text: "System event", detail: null });
});

test("entries with model messages and entries without a string kind get no pill", () => {
	assert.equal(pillFor({ kind: "pi.user", model: [{ role: "user", content: "hello" }] }), null);
	assert.equal(pillFor({ kind: "pi.mystery", model: [{ role: "assistant", content: [] }] }), null);
	assert.equal(pillFor(null), null);
	assert.equal(pillFor(undefined), null);
	assert.equal(pillFor({}), null);
	assert.equal(pillFor({ kind: 42 }), null);
});

test("foldBandText names the range, count, and folded tokens when present", () => {
	assert.deepEqual(
		foldBandText({ kind: "bc.fold", data: { startRef: "m00001", endRef: "m00120", refs: ["a", "b"], summary: "s" } }),
		{ head: "History folded", meta: "m00001–m00120 · 2 entries" },
	);
	assert.deepEqual(foldBandText({ kind: "bc.fold", data: { startRef: "m00001", endRef: "m00001", refs: ["a"] } }), { head: "History folded", meta: "m00001 · 1 entry" });
	assert.deepEqual(foldBandText({ kind: "bc.fold", data: { refs: [], sourceTokens: 12345 } }), { head: "History folded", meta: "0 entries · ~12k tokens folded" });
	assert.deepEqual(foldBandText({ kind: "bc.fold", data: { refs: Array(1191).fill("x"), sourceTokens: 261000, startRef: "m00001", endRef: "m01191" } }), { head: "History folded", meta: "m00001–m01191 · 1,191 entries · ~261k tokens folded" });
	assert.deepEqual(foldBandText({ kind: "pi.compaction", data: { summary: "s" } }), { head: "History folded", meta: "" });
});;

test("a model-error pill is a fail pill carrying detail, falling back to reason (VF1)", () => {
	assert.deepEqual(pillFor({ kind: "model-error", data: { reason: "model_error", detail: "ctx exceeded", taskId: "t1" } }), { tone: "fail", kind: "event", text: "Model error", detail: "ctx exceeded" });
	assert.deepEqual(pillFor({ kind: "model-error", data: { reason: "model_error" } }), { tone: "fail", kind: "event", text: "Model error", detail: "model_error" });
	assert.deepEqual(pillFor({ kind: "model-error", data: {} }), { tone: "fail", kind: "event", text: "Model error", detail: null });
});
test("WA-5: fold bands and error tags are wired in the builder and CSS (statics)", () => {
	const root = join(import.meta.dirname, "..");
	const js = readFileSync(join(root, "public", "app.js"), "utf8");
	assert.ok(js.includes('band.className = `fold-band ${kindClass(it.kind)}`'), "fold pills render as bands");
	assert.ok(js.includes('"Show summary"'), "band summary opens on demand");
	assert.ok(js.includes("fold-row"), "fold icon renders in a gutter row outside the band");
	assert.ok(js.includes("appendKindIconBody(row, it.kind, band)"), "fold row uses the shared kind gutter helper");
	assert.ok(js.includes("box.appendChild(row)"), "fold gutter row is what the entry box receives");
	assert.ok(!js.includes("fold-band-icon"), "fold icon is no longer inside the band");
	assert.ok(js.includes('errTag.className = "tool-error-tag"'), "error rows carry the Error tag");
	assert.ok(js.includes('errTag.textContent = "Error"'), "error tag word");
	const css = readFileSync(join(root, "public", "app.css"), "utf8");
	assert.ok(css.includes(".fold-band {"), "fold band CSS exists");
	assert.ok(css.includes(".entry > .fold-row"), "fold row joins the kind gutter grid");
	assert.ok(css.includes(".entry.run-row, .entry > .fold-row { display: grid; grid-template-columns: 36px minmax(0, 1fr);"), "fold row shares the exact gutter grid template");
	assert.ok(!css.includes("fold-band-icon"), "no in-band fold icon CSS");
	assert.ok(css.includes(".tool-error-tag {"), "error tag CSS exists");
	assert.ok(css.includes(".pill-fail { border-color: var(--err); }"), "fail chips have a red border");
});
