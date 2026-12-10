# STATE

## Current (agent_b, branch agent/b-sidebar-working)
- User approved all three new features (SWI sidebar working indicator, SQ queued steer visibility, BN browser notifications) on 2026-12-10; doing them sequentially, one branch/PR each: SWI first (this branch), then SQ, then BN.
- SWI1 spike running (researcher delegate); SQ1 spike also running in parallel. Baseline on this host: `npm run typecheck` clean, targeted working/steer tests 10/10 pass. PR #148 already merged to main (e3208d5).

## Next step
- Land SWI1 decision in NOTES.md, implement SWI2/SWI3, verify SWI4, PR + merge; then repeat for SQ and BN on their own branches. Do not touch harness (capital-P checkout stack) or llama_cpp containers.

## How to run / test
- Targeted: node --import tsx --test tests/working*.test.ts tests/steer*.test.ts
- Full: npm run typecheck && npm test on this host (normal host here; /proc available).

## Known / needs user
- Older PLAN items still user-blocked: 5.2 (second account), 12.6/S4 (prod deploy), SA4 decisions D1-D6, 14.5 (OpenAI/Meta key). Not in scope for this run.
- Disk /var/home ~98% used (~11G free) — avoid large builds.
