# STATE

## Current (agent_b, branch agent/b-steer-queued)
- SWI merged to main (PR #150, 3afef68) and re-verified on pi-durable 1.9.0 (707/707). Main now runs pi 1.9.0 (PR #149).
- SQ in progress: SQ1 spike done and recorded in NOTES (show queued steer AND follow-up, labelled differently; re-verified on 1.9). Implementing SQ2 (src/steer.ts extractor + server `queued` field) and SQ3 (public/steer-view.js + queued card above composer).

## Next step
- Finish SQ2/SQ3 with tests (tests/steer-queued.test.ts, tests/steer-view.test.ts), full suite + typecheck, browser smoke, then PR + merge SQ. Then BN on agent/b-browser-notify. Do not touch harness (capital-P checkout stack) or llama_cpp containers.

## How to run / test
- Targeted: node --import tsx --test tests/steer*.test.ts tests/working*.test.ts
- Full: npm run typecheck && npm test on this host.

## Known / needs user
- Older PLAN items still user-blocked: 5.2 (second account), 12.6/S4 (prod deploy), SA4 decisions D1-D6, 14.5 (OpenAI/Meta key). Not in scope.
- Disk /var/home ~98% used (~11G free) — avoid large builds.
- SWI live parked-run visual check still deferred to next dev deploy (see NOTES SWI entry).
