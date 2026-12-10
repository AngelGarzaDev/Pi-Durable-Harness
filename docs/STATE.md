# STATE

## Current (agent_b, branch agent/b-steer-queued)
- SQ (queued steer/follow-up visibility) implemented and verified: typecheck clean, full suite 714/714. Ready for PR + merge. Browser check recorded in NOTES (queued card rendered from a live steer; success-path leave-with-entry proven by tests/steer-queued.test.ts).
- Merged to main so far this run: SWI (PR #150). Main is on pi-durable 1.9.0.

## Next step
- PR + merge SQ, then BN on branch agent/b-browser-notify: BN1 decision in NOTES, public/notify-view.js pure helper + Settings opt-in + notifications in the view handler, tests/notify-view.test.ts, browser smoke, PR + merge. Do not touch harness (capital-P checkout stack) or llama_cpp containers.

## How to run / test
- Targeted: node --import tsx --test tests/steer*.test.ts tests/notify*.test.ts
- Full: npm run typecheck && npm test on this host.

## Known / needs user
- Older PLAN items still user-blocked: 5.2 (second account), 12.6/S4 (prod deploy), SA4 decisions D1-D6, 14.5 (OpenAI/Meta key). Not in scope.
- Disk /var/home ~98% used (~11G free) — avoid large builds.
- SWI live parked-run visual check still deferred to next dev deploy (see NOTES SWI entry).
