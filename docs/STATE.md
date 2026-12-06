# STATE

## Current (agent_b, branch agent/b-rt1-record)
- RT1 merged: PR #136 into main, merge commit c59bec943fa0c9eb0e5e273fcfc6be0ba37d4660 (head cfc8c3a). Runner now typechecked (tsconfig.runner.json, both configs in `npm run typecheck`); confine.ts import normalized to .js.
- Discovery pass 2 (2026-12-06): no candidate above the bar. IDEAS "Maybe now" all closed; dev + prod healthz ok via SSH read-only check (dev-verify on 0.0.0.0:18787, prod untouched). Merges since dev build are docs/typecheck-only.

## Next step
- This record branch (agent/b-rt1-record) to PR/merge. After that, everything left is user-blocked (PLAN 5.2, 12.6, S4, SA4, 14.5; IDEAS "For the user").

## How to run / test
- `npm run typecheck && npm test`: typecheck clean (src + runner); suite 687 tests, 682 pass, 3 skipped, 2 pre-existing runner-browser fails.
- Health (TrueNAS, checked 2026-12-06): prod `http://127.0.0.1:8787/healthz` ok, dev `http://127.0.0.1:18787/healthz` ok.

## Known / needs user
- Never plain `docker compose up` in the dev checkout — always `docker compose -p pi-durable-web-dev-verify ...`. Never print/commit secrets. Prod/harness containers must not be touched.
