# STATE (agent_b, 2026-12-05)

## Who
agent_b. Branches `agent/b-<task>`. Rules in docs/WORKFLOW.md (unattended mode section).

## Current task
Allow always for pushes, per chat (PLAN "Plan: Allow always for pushes", AA1). Code and tests done; suite green (368 pass). Commit, rebase on origin/main, push, open PR, merge with a merge commit.

## Done
- Update-bar fix merged earlier (PR #23, commit 77b8b08).
- AA1: per-chat "Pushes without asking" switch; card choice "Allow always for this chat"; re-auth + audit; tests in tests/push-approval.test.ts.

## Open
- Redeploy the app on the host so the update-bar fix and this change are live: `docker compose up -d --build`, then `curl -s http://127.0.0.1:8787/healthz` should return `ok`. Not possible from this container.
- PR write may return 403 for agent_b tokens.

## How to run
- npm run typecheck && npm test

## Needs you
- Host redeploy (see Open).
