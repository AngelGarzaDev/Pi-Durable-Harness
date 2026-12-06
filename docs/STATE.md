# STATE

## Current (agent_b, branch agent/b-discovery-dev-verify)
- DV1 is DONE via a separate clearly labeled dev stack on TrueNAS: project `pi-durable-web-dev-verify`, checkout `/mnt/servicesTank/docker-volumes/pi/Pi-Durable-Web-Dev-Verify` at main `7802d32`, host port `127.0.0.1:18787`, containers `pi-durable-web-dev-verify-{app,runner,portal}`. Live checks passed 2026-12-06: healthz `ok`; WS `push-allow-set` refusal returned `reauth:true`; confined bash (Orchestrator off, internet on) ran `pwd` in `/workspace/alpha` with `exitCode 0`. Checks were run by healthz/curl + WS/HTTP scripts because this harness has no interactive browser tool.
- Existing harness stack was not rebooted/restarted/recreated/stopped: `pi-durable-web-app-1`, `pi-durable-web-runner-1`, `pi-durable-web-portal-1`. AGENTS.md is local-only/gitignored, so this file + NOTES carry the durable rule.
- Local targeted push/reauth suites re-run 20/20. `tests/runner-confine.test.ts` still cannot run in this sandbox (known runner/bwrap environment failures), but BW6 is closed by the dev-stack live check. Branch `agent/b-discovery-dev-verify` is local only (ahead of origin/main); push/open PR needs user approval. Do not print secrets.

## Next step
- Commit the DV1 docs update on this branch. Keep the dev stack running unless the user says otherwise; use it (never the existing harness stack) for further live checks.
- Remaining needs-user items are listed in docs/IDEAS.md (prod approval, OpenAI/Meta keys, tool-result stubbing policy) and sign-in-gated browser checks.

## How to run / test
- `npm run typecheck && npm test` (full-suite gate for code changes; sandbox typecheck has a pre-existing typescript-go `/proc/self/exe` panic recorded in NOTES).
- Dev stack health: `curl -s http://127.0.0.1:18787/healthz` returns `ok`. Existing harness health remains `http://127.0.0.1:8787/healthz`.
- For app behavior checks, use WS/HTTP scripts against the dev stack; this harness has no interactive browser tool for sign-in UI checks.

## Known / needs user
- Dev stack secrets are separate (mode 600, gitignored, never printed). The Anthropic key in the dev stack is a placeholder; model calls were not needed for these checks.
- Push/open PR for this branch, prod changes, OpenAI/Meta keys, and tool-result stubbing policy still need user decisions (see docs/IDEAS.md).
- Many browser visual checks remain sign-in-gated (see docs/IDEAS.md); treat CSS/JS changes as unproven until browser-checked.
