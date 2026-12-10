# STATE

## Current (agent_b, branch agent/b-browser-notify)
- Merged to main this run: SWI (PR #150), SQ (PR #151). Main is on pi-durable 1.9.0.
- BN in progress: BN1 decision recorded in NOTES (questions + push approvals, open chat only, hidden/unfocused only, Settings opt-in + localStorage, dedupe tag per key). Implementing BN2 (public/notify-view.js + app.js wiring + settings checkbox) and BN3 tests.

## Next step
- Finish BN2/BN3, full suite + typecheck, browser smoke (stubbed Notification if needed; record honestly), tick BN1-BN4, PR + merge, then final STATE summary. Do not touch harness (capital-P checkout stack) or llama_cpp containers.

## How to run / test
- Targeted: node --import tsx --test tests/notify-view.test.ts
- Full: npm run typecheck && npm test on this host.

## Known / needs user
- Older PLAN items still user-blocked: 5.2 (second account), 12.6/S4 (prod deploy), SA4 decisions D1-D6, 14.5 (OpenAI/Meta key). Not in scope.
- Disk /var/home ~98% used (~11G free) — avoid large builds.
- SWI live parked-run visual check still deferred to next dev deploy (see NOTES SWI entry).
