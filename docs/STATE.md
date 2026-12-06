# STATE

## Current (agent_b, branch agent/b-runner-typecheck)
- RT1 DONE 2026-12-06: runner/ now typechecked. New tsconfig.runner.json (strict, noEmit, include runner); `npm run typecheck` runs both configs; runner/confine.ts import `./guard.ts` -> `./guard.js` (only error in runner/). Tests: tests/runner-typecheck.test.ts (3). Closes the BW6-class gap from docs/IDEAS.md.
- `npm run typecheck` clean. `npm test`: 687 tests, 682 pass, 3 skipped, 2 fail — both pre-existing tests/runner-browser.test.ts fails, identical on clean main (679 pass there).

## Next step
- Push/PR for agent/b-runner-typecheck needs approval path per WORKFLOW.md (git_push tool, then open/merge PR). All other unticked PLAN items are user-blocked (5.2, 12.6, S4, SA4, 14.5).
- If continuing discovery: next IDEAS.md candidate is dev-stack redeploy of merged fixes (needs TrueNAS SSH + user go-ahead for any prod touch; dev only).

## How to run / test
- `npm run typecheck && npm test` (typecheck now covers src/ and runner/).
- Health (TrueNAS): prod `http://127.0.0.1:8787/healthz`, dev `http://127.0.0.1:18787/healthz` (both ok 2026-12-06).

## Known / needs user
- Never plain `docker compose up` in the dev checkout — `compose.yaml name: pi-durable-web` overrides the project. Always `docker compose -p pi-durable-web-dev-verify ...`. Never print/commit secrets.
- Prod/harness containers `pi-durable-web-{app,runner,portal}-1` must not be touched.
