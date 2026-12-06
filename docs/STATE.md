# STATE

## Current (agent_b, branch agent/b-discovery-2)
- Merged today: PR #136 RT1 runner typecheck (c59bec9), PR #137 record (f32c2cce), PR #138 BT1 browser-test exec tmpdir (278ec96). Suite fully green: 687 tests, 684 pass, 0 fail, 3 skipped; typecheck covers src + runner.
- Discovery passes 4 and 5 (2026-12-06): nothing above the bar in two consecutive passes. This branch records that; after it merges, work stops per the keep-going rule.

## Next step
- Merge agent/b-discovery-2 (docs only). Then user-blocked only: PLAN 5.2, 12.6, S4, SA4, 14.5; IDEAS "For the user".

## How to run / test
- `npm run typecheck && npm test`.
- Health (TrueNAS, checked 2026-12-06): prod `http://127.0.0.1:8787/healthz` ok, dev `http://127.0.0.1:18787/healthz` ok.

## Known / needs user
- Never plain `docker compose up` in the dev checkout — always `docker compose -p pi-durable-web-dev-verify ...`. Never print/commit secrets. Prod/harness containers must not be touched.
