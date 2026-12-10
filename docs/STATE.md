# STATE

## Current (agent_b, branch agent/b-sidebar-working)
- SWI (sidebar working indicator) implemented and verified: typecheck clean, full suite 707/707 on this host. Ready for PR + merge. Browser smoke done against a local server (dot renders during a run, clears after); live parked-run visual check deferred to next dev deploy (see NOTES SWI entry).
- User approved all three new features (SWI, SQ, BN) on 2026-12-10; doing them sequentially, one branch/PR each. SQ1 spike is DONE (researcher del_mxgwfkyo_z5e1: pi.inbox items carry mode steer/followUp — show both, labelled differently; extractor spec in its report) — next branch is SQ.

## Next step
- PR + merge SWI, then branch agent/b-steer-queued: claim SQ1, record the SQ1 decision in NOTES, implement src/steer.ts extractor + server `queued` field + browser card (SQ2/SQ3), verify SQ4, PR + merge. Then BN on agent/b-browser-notify. Do not touch harness (capital-P checkout stack) or llama_cpp containers.

## How to run / test
- Targeted: node --import tsx --test tests/working*.test.ts tests/steer*.test.ts
- Full: npm run typecheck && npm test on this host (normal host here; /proc available).

## Known / needs user
- Older PLAN items still user-blocked: 5.2 (second account), 12.6/S4 (prod deploy), SA4 decisions D1-D6, 14.5 (OpenAI/Meta key). Not in scope for this run.
- Disk /var/home ~98% used (~11G free) — avoid large builds.
