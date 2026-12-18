import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error browser module, plain JS
import { toolSummary, extractEvidenceId } from "../public/views/tool-view.js";

// GUI audit: collapsePlan/expandLabel were removed with their production-dead code
// (tool rows render full text in <details>); these tests cover the live helpers.

test("toolSummary never splits a surrogate pair at the cut", () => {
	const text = "a".repeat(159) + "😀" + "tail"; // the emoji's high surrogate lands at index 159
	const summary = toolSummary(text);
	assert.ok(summary.endsWith("…"));
	assert.ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(summary), "no lone high surrogate");
	assert.ok(!/(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(summary), "no lone low surrogate");
	assert.equal(toolSummary("😀bc", 1), "…", "cutting inside the first pair drops it instead of emitting half of it");
});

test("toolSummary at or under the limit is unchanged", () => {
	assert.equal(toolSummary("abc", 3), "abc");
	assert.equal(toolSummary("😀", 2), "😀");
});

test("extractEvidenceId requires the key to stand alone", () => {
	assert.equal(extractEvidenceId('{"evidence_id":"rea_abc123"}'), "rea_abc123");
	assert.equal(extractEvidenceId("evidence_id: rea_xyz-1\nmore"), "rea_xyz-1");
	assert.equal(extractEvidenceId("xevidence_id: rea_nope"), null, "letter-prefixed longer word does not match");
	assert.equal(extractEvidenceId("my_evidence_id: rea_nope"), null, "underscore-prefixed longer word does not match");
	assert.equal(extractEvidenceId("evidence_id_extra: rea_nope"), null, "suffixed longer word does not match");
});

test("extractEvidenceId returns null for an over-long candidate instead of a truncated wrong id", () => {
	assert.equal(extractEvidenceId(`evidence_id: ${"a".repeat(121)}`), "a".repeat(121));
	assert.equal(extractEvidenceId(`evidence_id: ${"a".repeat(122)}`), null);
	assert.equal(extractEvidenceId(`evidence_id: rea_${"b".repeat(200)}`), null);
});

test("extractEvidenceId skips one-char and over-long candidates instead of masking a later valid one", () => {
	assert.equal(extractEvidenceId("evidence_id: a"), null, "a one-char candidate is not an id");
	assert.equal(extractEvidenceId(`evidence_id: ${"a".repeat(122)}\nevidence_id: rea_ok1`), "rea_ok1", "an over-long first candidate does not mask a later valid one");
	assert.equal(extractEvidenceId("evidence_id: a\nevidence_id: rea_ok2"), "rea_ok2", "a one-char first candidate does not mask a later valid one");
});
