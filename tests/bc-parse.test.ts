import { test } from "node:test";
import assert from "node:assert/strict";
import { parseCompressArgs } from "../src/extensions/billion-context/parse-compress-input.ts";

const ok = { content: [{ startRef: "m00001", endRef: "m00004", summary: "Did X." }] };

test("strict object parses to one range", () => {
  const r = parseCompressArgs(ok);
  assert.equal(r.diagnostics.kind, "ok");
  assert.equal(r.diagnostics.ok, true);
  assert.deepEqual(r.ranges, [{ startRef: "m00001", endRef: "m00004", summary: "Did X." }]);
});

test("fenced JSON string parses", () => {
  const raw = "```json\n" + JSON.stringify(ok) + "\n```";
  const r = parseCompressArgs(raw);
  assert.equal(r.ranges.length, 1);
  assert.equal(r.ranges[0].startRef, "m00001");
});

test("trailing comma is tolerated", () => {
  const raw = '{"content":[{"startRef":"m00001","endRef":"m00002","summary":"S",},],}';
  assert.equal(parseCompressArgs(raw).ranges.length, 1);
});

test("whole arguments object stringified twice (gateway drift)", () => {
  const r = parseCompressArgs(JSON.stringify(JSON.stringify(ok)));
  assert.equal(r.ranges.length, 1);
});

test("single-quoted JSON is repaired and flagged", () => {
  const raw = "{'content': [{'startRef': 'm00001', 'endRef': 'm00002', 'summary': 'S'}]}";
  const r = parseCompressArgs(raw);
  assert.equal(r.ranges.length, 1);
  assert.equal(r.diagnostics.quoteSalvage, true);
});

test("a single entry object where the array belongs is recovered", () => {
  const r = parseCompressArgs({ content: { startRef: "m00001", endRef: "m00002", summary: "S" } });
  assert.equal(r.ranges.length, 1);
  assert.equal(r.diagnostics.contentSalvage, true);
});

test("truncated stream keeps complete entries and drops the partial one", () => {
  const full = '{"content":[{"startRef":"m00001","endRef":"m00002","summary":"A"},{"startRef":"m00003","endRef":"m00004","summary":"B that is cut';
  const r = parseCompressArgs(full);
  assert.equal(r.diagnostics.kind, "truncated");
  assert.deepEqual(r.ranges.map((x) => x.summary), ["A"]);
});

test("empty and wrong-shape inputs are reported, never thrown", () => {
  assert.equal(parseCompressArgs(null).diagnostics.kind, "empty-input");
  assert.equal(parseCompressArgs(undefined).diagnostics.kind, "empty-input");
  assert.equal(parseCompressArgs([1, 2]).diagnostics.kind, "not-object");
  assert.equal(parseCompressArgs({}).diagnostics.kind, "missing-content");
  assert.equal(parseCompressArgs({ content: "x" }).diagnostics.kind, "content-not-array");
  assert.equal(parseCompressArgs({ content: [] }).diagnostics.kind, "no-valid-ranges");
});

test("invalid entries are dropped and counted with reasons", () => {
  const r = parseCompressArgs({
    content: [{ startRef: "m00001", endRef: "m00002", summary: "" }, { startRef: "m00001", endRef: "m00002", summary: "good" }],
  });
  assert.equal(r.ranges.length, 1);
  assert.equal(r.ranges[0].summary, "good");
  assert.equal(r.diagnostics.invalidItems, 1);
  assert.ok((r.diagnostics.invalidReasons ?? []).length >= 1);
});

test("BC13: a same-line summary is salvaged; a bare header is still refused with a reason", () => {
  // The missing-summary reason has always promised the summary may sit on the same line as
  // the refs, but it was rejected unconditionally (2026-12-10 boundary bug: dozens of generic
  // no-valid-ranges retries). Header-only input is invalid today, so salvaging cannot break
  // valid calls.
  const sameLine = parseCompressArgs({ content: "m00748–m00870 — Summary text here." });
  assert.equal(sameLine.ranges.length, 1);
  assert.equal(sameLine.ranges[0].summary, "Summary text here.");
  const colon = parseCompressArgs({ content: "m00748–m00870 topic: Summary text here." });
  assert.equal(colon.ranges.length, 1);
  const bare = parseCompressArgs({ content: "m00748–m00870" });
  assert.equal(bare.ranges.length, 0);
  assert.equal(bare.diagnostics.kind, "no-valid-ranges");
  assert.match(bare.diagnostics.invalidReasons?.[0] ?? "", /missing summary/);
  // A proper next-line summary still wins over the header text (topic case unchanged).
  const proper = parseCompressArgs({ content: "m00748–m00870 topic\nSummary text." });
  assert.equal(proper.ranges[0].summary, "Summary text.");
  assert.equal(proper.ranges[0].topic, "topic");
});

test("optional topic and per-call summaryMaxChars survive parsing", () => {
  const r = parseCompressArgs({
    content: [{ startRef: "m00001", endRef: "m00002", summary: "S", topic: "setup", summaryMaxChars: 500 }],
  });
  assert.equal(r.ranges[0].topic, "setup");
  assert.equal(r.ranges[0].summaryMaxChars, 500);
});
