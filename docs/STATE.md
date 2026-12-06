# STATE

## Current (agent_b, branch agent/b-browser-test-tmpdir)
- BT1 DONE 2026-12-06 (unmerged): runner-browser tests now use an exec-probed temp dir; full suite green (687 tests, 684 pass, 0 fail, 3 skipped). RT1 merged (PR #136, c59bec9); record PR #137 merged (f32c2cce).
- Discovery passes: pass 2 found nothing above the bar; pass 3 found BT1 (repeated noexec-/tmp quirk), now fixed.

## Next step
- Push/PR/merge agent/b-browser-test-tmpdir. After that, everything left is user-blocked (PLAN 5.2, 12.6, S4, SA4, 14.5; IDEAS "For the user").

## How to run / test
- `npm run typecheck && npm test` (typecheck covers src + runner; suite green under default TMPDIR).
- Health (TrueNAS, checked 2026-12-06): prod `http://127.0.0.1:8787/healthz` ok, dev `http://127.0.0.1:18787/healthz` ok.

## Known / needs user
- Never plain `docker compose up` in the dev checkout — always `docker compose -p pi-durable-web-dev-verify ...`. Never print/commit secrets. Prod/harness containers must not be touched.
