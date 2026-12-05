# STATE (2026-12-05)

agent_b: goals 1–3 (turn-limit notice, steer timing, review tasks) confirmed complete; PLAN.md and this file updated to match.

## Current task
None open from the original agent_b mission. Goals 1–3 are done (tests and NOTES entries exist).

## Repo
- Path: /workspace/durable-web (not Pi_Durable_Harness_dev/durable-web).
- Branch: agent/b-about-dialog, clean working tree, last commit ebb5df1 (About dialog).
- main includes PR #53, #54, #56.

## How to run
- Typecheck and tests: npm run typecheck && npm test (suite was 490 pass, 0 fail at last run).
- Single file: node --import tsx --test tests/<name>.test.ts
- Dev: docker compose up -d --build; curl -s http://127.0.0.1:8787/healthz returns ok.
- After docker compose up on dev: docker network connect pi-ssh-test_lab pi-durable-web-portal-1.

## Known / open
- About dialog (ebb5df1) not yet deployed and not visually checked in a browser.
- Sidebar × hover change (PR #56) not yet deployed; needs a visual check on dev.
- Flake (not reproduced): tests/preflight.test.ts "repository manifest passes".
- PLAN.md Goals 4–13 remain as recorded in that file (Goal 5.2 needs a second host account).

## Needs you
- Confirm whether to push agent/b-about-dialog (GitHub push needs your approval per the workflow).
- Visual check of the About dialog and sidebar × on dev.
