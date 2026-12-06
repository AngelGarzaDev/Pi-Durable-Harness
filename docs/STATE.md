# STATE

## Current (agent_b, branch agent/b-discovery-dev-verify)
- DV1 is BLOCKED by the user no-reboot rule: do not reboot/restart/recreate/stop the existing Pi Durable harness stack (`pi-durable-web-app-1`, `pi-durable-web-runner-1`, `pi-durable-web-portal-1`). AGENTS.md is local-only/gitignored, so this file + NOTES carry the durable rule.
- Read-only TrueNAS verification for main `7802d32` is done: `healthz ok`, app container healthy, image created after PR #134 merge; container files confirm push-allow fix (`public/app.js` `msg.reauth` count 2, line 1530; `src/server.ts` `reauthRefusal` line 801, refusal line 1157).
- Local targeted push/reauth suites re-run 20/20. `tests/runner-confine.test.ts` cannot run in this sandbox (known runner/bwrap environment failures), so BW6 live check is not closed here.
- Branch `agent/b-discovery-dev-verify` is local only (ahead of origin/main); push/open PR needs user approval (per git_push rule). Do not print secrets.

## Next step
- DOC1 done on this branch: STATE trimmed to 21 lines and stale merged history removed (docs-only). Verified 2026-12-06: `git diff --check` clean; targeted push/reauth suites 20/20. Commit docs next.
- After DOC1, remaining DV1 live checks (WS push-allow-set refusal `reauth:true`; BW6 confined bash with Orchestrator off) need a separate clearly labeled dev stack from main `7802d32` with distinct project/ports/names, or user approval; not created unattended.

## How to run / test
- `npm run typecheck && npm test` (full-suite gate for code changes; sandbox typecheck has a pre-existing typescript-go `/proc/self/exe` panic recorded in NOTES).
- For this docs cleanup: `node --import tsx --test tests/push-allow-ws.test.ts tests/push-approval.test.ts tests/push-allow-decision.test.ts tests/reauth-gate.test.ts`.
- Dev deploy only for a separate dev stack (never the existing harness stack): `docker compose up -d --build`; confirm `curl -s http://127.0.0.1:8787/healthz` returns `ok`.

## Known / needs user
- Existing harness stack was left untouched. No secrets printed; `secrets/` stays gitignored and mode 600.
- Push/open PR for this branch, creation of a separate dev stack, prod changes, OpenAI/Meta keys, and tool-result stubbing policy all need user decisions (see docs/IDEAS.md).
- Many browser visual checks remain sign-in-gated (see docs/IDEAS.md); treat CSS/JS changes as unproven until browser-checked.
