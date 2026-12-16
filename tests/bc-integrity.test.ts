import { test } from "node:test";
import assert from "node:assert/strict";
import type { CoreMessage } from "../src/extensions/billion-context/kernel-types.ts";
import { adjustBoundariesForToolPairs, buildToolPairExtremes } from "../src/extensions/billion-context/tool-pairs.ts";
import { computeTurnGroups, computeIntegrityWithdrawals } from "../src/extensions/billion-context/turn-integrity.ts";

const m = (id: string, role: CoreMessage["role"], contentType: CoreMessage["contentType"], extra: Partial<CoreMessage> = {}): CoreMessage =>
  ({ id, role, contentType, ...extra });

// 0 user, 1 call A, 2 text, 3 result A, 4 user, 5 call B, 6 result B
const transcript: CoreMessage[] = [
  m("u1", "user", "text"),
  m("c1", "assistant", "tool-call", { toolCallId: "A", toolName: "bash" }),
  m("a1", "assistant", "text"),
  m("r1", "tool", "tool-result", { toolCallId: "A", toolName: "bash" }),
  m("u2", "user", "text"),
  m("c2", "assistant", "tool-call", { toolCallId: "B", toolName: "read" }),
  m("r2", "tool", "tool-result", { toolCallId: "B", toolName: "read" }),
];

test("buildToolPairExtremes gives the lowest and highest index per call id", () => {
  const ext = buildToolPairExtremes(transcript);
  assert.deepEqual(ext.get("A"), [1, 3]);
  assert.deepEqual(ext.get("B"), [5, 6]);
  assert.equal(ext.has("missing"), false);
});

test("a range that cuts a call from its result is widened to include the result", () => {
  // range 1..1 holds the call A only; its result sits at 3
  assert.deepEqual(adjustBoundariesForToolPairs(1, 1, transcript), { startIndex: 1, endIndex: 3 });
});

test("a range holding a result pulls its call in", () => {
  // range 3..3 holds result A only; call at 1
  assert.deepEqual(adjustBoundariesForToolPairs(3, 3, transcript), { startIndex: 1, endIndex: 3 });
});

test("a range that already holds whole pairs is unchanged", () => {
  assert.deepEqual(adjustBoundariesForToolPairs(0, 6, transcript), { startIndex: 0, endIndex: 6 });
});

test("a compress call is never used as a seed, so the range is not widened from it", () => {
  const msgs: CoreMessage[] = [
    m("u", "user", "text"),
    m("c", "assistant", "tool-call", { toolCallId: "X", toolName: "compress" }),
    m("r", "tool", "tool-result", { toolCallId: "X" }),
  ];
  // kernel tool-pairs.ts skips toolName "compress" when seeding; the result is outside the range but not pulled in
  assert.deepEqual(adjustBoundariesForToolPairs(1, 1, msgs), { startIndex: 1, endIndex: 1 });
});

test("turn groups keep a call and its result together and leave user messages ungrouped", () => {
  const groups = computeTurnGroups(transcript);
  const flat = groups.flat();
  assert.ok(groups.some((g) => g.includes("c1") && g.includes("r1")), "call A and result A grouped");
  assert.ok(groups.some((g) => g.includes("c2") && g.includes("r2")), "call B and result B grouped");
  assert.equal(flat.includes("u1"), false);
  assert.equal(flat.includes("u2"), false);
  // groups are disjoint
  assert.equal(new Set(flat).size, flat.length);
});

test("folding a call without its result withdraws the call (no split pairs survive)", () => {
  const w = computeIntegrityWithdrawals(transcript, new Set(["c1"]));
  assert.ok(w.withdrawn.has("c1"), "the orphan call is withdrawn from folding");
  assert.ok(w.splitPairCount >= 1);
});

test("folding a whole turn withdraws nothing", () => {
  const w = computeIntegrityWithdrawals(transcript, new Set(["c1", "a1", "r1"]));
  assert.equal(w.withdrawn.size, 0);
  assert.equal(w.splitPairCount, 0);
});
