# STATE (2026-12-06)

## Current task
agent_b working indicator (branch agent/b-working-indicator): commit, push, open PR into main, merge with merge commit once `npm run typecheck && npm test` passes on the head. Record PR number and merge SHA in docs/NOTES.md.

## How to run
- npm run typecheck && npm test
- Dev deploy: docker compose up -d --build; curl -s http://127.0.0.1:8787/healthz returns ok.

## Known / open
- Working indicator browser visual check not done (needs sign-in).
- Scroll-follow (agent/scroll-follow, PR #66 merged) not checked in a real browser.
- `ps` missing in runner image (pre-existing, harmless).

## Needs you
- Prod runner (pi-durable-prod-runner-1): bash is refused because deploy/production/compose.yaml lacks seccomp=unconfined. Approve adding it and a prod redeploy (docs/PRODUCTION.md). Details in docs/NOTES.md 2026-12-05 prod bash entry.
