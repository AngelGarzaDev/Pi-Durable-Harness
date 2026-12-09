# STATE

## Current (agent_b, branch agent/b-browser-container)
- Browser in its own container: B1-B4 done (browser service + runner HTTP client + orchestrator gate dropped + close cleanup). Commits on agent/b-browser-container; merging to main per user request 2026-12-09.
- Verify: `npm run typecheck && npm test` (run fresh before merge; see NOTES 2026-12-09 for design + residual).

## Next step
- Merge agent/b-browser-container into main, record merge in docs/NOTES.md + PLAN B5. Then B5 live dev-verify check (example.com screenshot in confined chat, two-chat isolation) when docker/TrueNAS access is available; never touch harness (pi-durable-web-{app,runner,portal}-1) or prod stacks.

## How to run / test
- `npm run typecheck && npm test`. New secret: `scripts/setup-secrets.sh` creates secrets/browser_token (prod: deploy/production/secrets/browser_token manually, see docs/UPGRADING.md).

## Known / needs user
- Push to GitHub blocked in this checkout (no secrets/github_repo_api_key; askpass attempts failed) — merge is local until the key is restored.
- Residual: address guard does not re-check in-page links/redirects; no TTL sweep for browser sessions (close cleans up).
