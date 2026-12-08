# STATE

## Current (agent_b, branch agent/b-rea-js)
- REA Phases 1-2 code complete, uncommitted: src/rea.ts, runner timeout plumbing, Dockerfile runner rea-agents@7.0.0, harness/server opt-in, evidence badge, tests/rea.test.ts. Suite: typecheck clean, 691 tests 688 pass 0 fail 3 skipped.
- Phase 0 spike committed 57e067c. README/DESIGN updated.

## Next step
- Commit REA Phases 1-2, dev deploy pi-durable-web-dev-verify (docker compose -p pi-durable-web-dev-verify up -d --build, healthz http://127.0.0.1:18787/healthz), then PR+merge per WORKFLOW.md. Never touch harness containers pi-durable-web-{app,runner,portal}-1 or prod.

## How to run / test
- `npm run typecheck && npm test`.

## Known / needs user
- REA retained Evidence dies with runner process; runner image +229MB. Dev stack is test only, not prod.
