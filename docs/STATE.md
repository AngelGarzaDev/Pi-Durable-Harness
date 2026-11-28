# STATE (rewritten 2026-11-28 ~15:10)

## Workflow (user m01861: agent_a)
Branch per task, rules in docs/WORKFLOW.md. This checkout is agent_a. Work on agent/a-<task>, merge to main only after user approval.

## Current task
Push tool on prod2 fails: bundle only looked at /workspace root. User chose option 2 (m01728): bundle the chat folder's repo.

## Done this session (all tested, suite 264 pass, typecheck clean)
- Per-folder GitHub grants UI + backend (fc91616, a773b8b). Dev and prod (a773b8b) deployed.
- Push bundle per chat folder: runner `folder` param, no parent fallback (this commit, not yet pushed/deployed).

## Current task (agent_a)
agent/a-push-branch: agent-branch push DONE + tests (270 pass). Next: push branch to origin, then ask user to approve ff merge to main.

## Next step
1. Commit this change, push to origin (askpass recipe, delete script), dev redeploy, healthz check.
2. Tell user: prod2 repo sits at /workspace/Pi_Durable_Harness_dev/durable-web, one level below its chat folder, so push stays refused until the repo is at the chat folder or the layout is decided.
3. Open PLAN items: G3 dev browser check; S4 new prod host; live haiku approval-card run (needs OK).

## How to run
- npm run typecheck && npm test (264 tests, about 3 min)
- Dev: docker compose up -d --build; curl -s http://127.0.0.1:8787/healthz -> ok

## Needs you
- prod2 repo layout (see step 2). Prod has no master_key, so the Secrets panel is off there.

## Known failures
- Test chats and files in workspace/app-data untouched; do not delete without approval.
