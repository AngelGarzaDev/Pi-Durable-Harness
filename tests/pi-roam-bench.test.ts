import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const read = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');
const SHA = '583bd4056f717d8fb42f518c91e432e72e9d5aff';
const DIG = 'sha256:92161bd46fb90ae229ff170d73c37f231bb152f52d2264b72b8ac5d00c760f21';
const DV = 'down' + ' -v';

test('analysis names pinned Roam commit and coordination terms', () => {
  const a = read('../docs/benchmarks/pi-roam/analysis.md');
  for (const t of [SHA, 'SessionControl', 'pi.agent-to-agent', 'requestId', 'things', 'CLAIMS.md', '## User task (verbatim)', 'Tell me what you are missing', 'non-comparable']) assert.ok(a.includes(t), 'analysis missing: ' + t);
});

test('compose pins own htpc project, loopback port, node user, :z, no prod binds', () => {
  const c = read('../bench/pi-roam/compose.yaml');
  for (const t of ['name: pi-roam-bench-a', '127.0.0.1:18787:8799', 'user: node', ':z', 'node:26', SHA]) assert.ok(c.includes(t), 'compose missing: ' + t);
  assert.ok(!c.includes('"8787:'), 'compose must not bind prod port 8787');
  assert.ok(!c.includes('"8790:'), 'compose must not bind prod port 8790');
  assert.ok(!c.includes(DV), 'compose must not contain volume-deleting down');
});

test('runbook pins project, sha, digest, build user, schema, teardown', () => {
  const r = read('../bench/pi-roam/runbook.md');
  for (const t of ['pi-roam-bench-a', SHA, '18787', 'SessionControl', 'results.jsonl', DIG, '--user 1002:1002', 'workerIdleSeconds', '## Teardown']) assert.ok(r.includes(t), 'runbook missing: ' + t);
  assert.ok(!r.includes(DV), 'runbook must not contain volume-deleting down');
});

test('bench-drive sketch pins verified SessionControl contract and honest status', () => {
  const s = read('../bench/pi-roam/plugin/bench-drive/server.ts');
  for (const t of ['SessionControl', SHA, 'NOT YET BUILT OR RUN', 'requestId', 'whenBusy', 'ANSWER_ENTRIES_MAX', 'cursor']) assert.ok(s.includes(t), 'sketch missing: ' + t);
});
