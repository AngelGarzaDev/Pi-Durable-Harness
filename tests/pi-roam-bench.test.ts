import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// PI-ROAM-BENCH harness pins (agent_a): the bench scaffolding must keep
// pointing at the pinned Roam commit, stay inside its own htpc project,
// and never publish or reference a production port.
const PINNED_ROAM_SHA = "583bd4056f717d8fb42f518c91e432e72e9d5aff";

function read(rel: string): string {
  return readFileSync(process.cwd() + "/" + rel, "utf8");
}

test("analysis names the pinned Roam commit and the coordination mechanisms", () => {
  const doc = read("docs/benchmarks/pi-roam/analysis.md");
  assert.ok(doc.includes(PINNED_ROAM_SHA), "pinned Roam sha");
  for (const term of ["SessionControl", "agent-to-agent", "pi.agent-to-agent", "requestId", "things layer"]) {
    assert.ok(doc.includes(term), "analysis mentions " + term);
  }
  for (const term of ["CLAIMS.md", "agent/shared-claims", "worktree", "PR-only"]) {
    assert.ok(doc.includes(term), "analysis contrasts " + term);
  }
});

test("compose publishes only the bench port and targets its own project dir", () => {
  const compose = read("bench/pi-roam/compose.yaml");
  assert.ok(compose.includes('"18787:8799"'), "bench port mapping");
  assert.ok(compose.includes("node:26"), "node 26 image");
  assert.ok(compose.includes(PINNED_ROAM_SHA), "roam sha label");
  // No production port published (18787 itself contains no prod port).
  assert.ok(!/(^|[^0-9])8787:/.test(compose), "no 8787 publish");
  assert.ok(!/(^|[^0-9])8790:/.test(compose), "no 8790 publish");
  assert.ok(!compose.includes("down -v"), "no destructive down");
});

test("runbook pins project, port, sha and the blocked pilot inputs", () => {
  const runbook = read("bench/pi-roam/runbook.md");
  assert.ok(runbook.includes("pi-roam-bench-a"), "own project");
  assert.ok(runbook.includes(PINNED_ROAM_SHA), "pinned sha");
  assert.ok(runbook.includes("18787"), "bench port");
  assert.ok(runbook.includes("SessionControl"), "drive mechanism named");
  assert.ok(runbook.includes("results.jsonl"), "results location named");
});

test("drive sketch stays a sketch tied to SessionControl", () => {
  const sketch = read("bench/pi-roam/plugin/bench-drive/server.ts");
  assert.ok(sketch.includes("SessionControl"), "SessionControl named");
  assert.ok(sketch.includes(PINNED_ROAM_SHA), "pinned sha in sketch header");
  assert.ok(sketch.includes("NOT YET BUILT OR RUN"), "honest sketch status");
});
