import { test } from "node:test";
import assert from "node:assert/strict";
import type { CoreMessage } from "../src/billion-context/kernel-types.ts";
import {
  buildToolPairExtremes,
  adjustBoundariesForToolPairs,
} from "../src/billion-context/tool-pairs.ts";
import {
  computeTurnGroups,
  computeIntegrityWithdrawals,
} from "../src/billion-context/turn-integrity.ts";

const user = (id: string): CoreMessage => ({ id, role: "user", contentType: "text", text: "q" });
const call = (id: string, callId: string): CoreMessage => ({
  id, role: "assistant", contentType: "tool-call", toolName: "read", toolCallId: callId,
});
const result = (id: string, callId: string): CoreMessage => ({
  id, role: "tool", contentType: "tool-result", toolName: "read", toolCallId: callId, text: "out",
});
const text = (id: string): CoreMessage => ({ id, role: "assistant", contentType: "text", text: "a" });
const reasoning = (id: string): CoreMessage => ({ id, role: "assistant", contentType: "reasoning", text: "thinking" });

test("pair extremes span the whole array, interleaved messages included", () => {
  const msgs = [call("c1", "t1"), user("u1"), text("a1"), result("r1", "t1")];
  assert.deepEqual(buildToolPairExtremes(msgs).get("t1"), [0, 3]);
});

test("a range ending on a call widens to include its result", () => {
  const msgs = [user("u0"), call("c1", "t1"), result("r1", "t1"), text("a1")];
  assert.deepEqual(adjustBoundariesForToolPairs(0, 1, msgs), { startIndex: 0, endIndex: 2 });
});

test("a range starting on a result widens back to its call", () => {
  const msgs = [user("u0"), call("c1", "t1"), result("r1", "t1"), text("a1")];
  assert.deepEqual(adjustBoundariesForToolPairs(2, 3, msgs), { startIndex: 1, endIndex: 3 });
});

test("chained interleaved pairs reach a fixed point", () => {
  // t1: 0..3, t2: 1..4. Range [0,0] pulls t1's result (3), which exposes t2 (1..4).
  const msgs = [call("c1", "t1"), call("c2", "t2"), text("x"), result("r1", "t1"), result("r2", "t2")];
  assert.deepEqual(adjustBoundariesForToolPairs(0, 0, msgs), { startIndex: 0, endIndex: 4 });
});

test("a range with no tool calls is unchanged", () => {
  const msgs = [user("u0"), text("a0"), user("u1")];
  assert.deepEqual(adjustBoundariesForToolPairs(0, 1, msgs), { startIndex: 0, endIndex: 1 });
});

test("turn group: reasoning, burst and its result form one atomic turn", () => {
  const msgs = [user("u0"), reasoning("r0"), call("c1", "t1"), result("res1", "t1"), text("a1"), user("u1")];
  const groups = computeTurnGroups(msgs);
  const flat = groups.flat();
  assert.ok(flat.includes("r0") && flat.includes("c1") && flat.includes("res1") && flat.includes("a1"));
  assert.ok(!flat.includes("u0") && !flat.includes("u1"), "user messages carry no turn group");
  const together = groups.find((g) => g.includes("c1"));
  assert.ok(together && together.includes("res1"), "call and its result share a group");
});

test("folding a call but not its result is withdrawn (pair split)", () => {
  const msgs = [user("u0"), call("c1", "t1"), result("res1", "t1"), text("a1")];
  const w = computeIntegrityWithdrawals(msgs, new Set(["c1"]));
  assert.ok(w.withdrawn.has("c1"), "the split call is withdrawn from folding");
  assert.ok(w.splitPairCount >= 1);
});

test("folding a whole pair is allowed (nothing withdrawn)", () => {
  const msgs = [user("u0"), call("c1", "t1"), result("res1", "t1"), text("a1")];
  const w = computeIntegrityWithdrawals(msgs, new Set(["c1", "res1"]));
  assert.equal(w.withdrawn.has("c1"), false);
  assert.equal(w.withdrawn.has("res1"), false);
});
