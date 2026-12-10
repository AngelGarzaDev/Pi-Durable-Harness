# STATE

## Summary (agent_b, 2026-12-09)
SWI (PR #150), SQ (PR #151) and BN (PR #152) are merged to main. This session also fixed the user-reported keep-going bug (branch agent/b-keep-going-review, PLAN 11.8, merging next): in chats with answer review on, the review hook (installed first, onYield first-result-wins) silently prevented keep-going from ever running. The review task now applies the precomputed keep-going decision when the answer stands. Full suite 726/726 + typecheck clean. Also found: the deployed dev build is stale (2026-12-05, pre-PR148/pre-1.9, keep-going default OFF) — redeploying current main fixes the "off by default" half of the report.

## Next step
- Merge PR for agent/b-keep-going-review, report root cause to the user, then stop. Older PLAN items remain user-blocked (5.2 second account, 12.6/S4 prod deploy, SA4 decisions D1-D6, 14.5 OpenAI/Meta key). Next dev deploy should visually re-check SWI's sidebar dot with a parked run.

## How to run / test
- Full: npm run typecheck && npm test on this host (726 tests).
- Dev stack is the main harness stack (capital-P checkout); redeploy from main only, never touch llama_cpp. This lowercase-pi checkout is the dev source on this host.

## Known / needs user
- Disk /var/home ~98% used (~11G free) — avoid large builds.
- Harness lesson (bit repeatedly): parallel tool calls in one block silently drop/roll back executions (writes, edits, bash results). Run tools sequentially and verify edits with grep.
