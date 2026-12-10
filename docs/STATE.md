# STATE

## Summary (agent_b, 2026-12-10)
All three new features are done, tested and merged to main: SWI sidebar working indicator (PR #150), SQ queued steer/follow-up visibility (PR #151), BN browser notifications (PR on agent/b-browser-notify, merging). Full suite 722/722 + typecheck clean at each merge. The only remaining caveat is SWI's live parked-run visual check, deferred to the next dev deploy (this checkout does not own the dev docker stack).

## Next step
- Merge BN PR, then stop: SWI/SQ/BN are complete. Older PLAN items remain user-blocked (5.2 second account, 12.6/S4 prod deploy, SA4 decisions D1-D6, 14.5 OpenAI/Meta key). Next dev deploy should visually re-check SWI's sidebar dot with a parked run.

## How to run / test
- Full: npm run typecheck && npm test on this host (722 tests).
- Dev stack is the main harness stack (capital-P checkout); redeploy from main only, never touch llama_cpp.

## Known / needs user
- Disk /var/home ~98% used (~11G free) — avoid large builds.
