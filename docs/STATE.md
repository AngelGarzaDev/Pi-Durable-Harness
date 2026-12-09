# STATE

## Current (agent_b, branch agent/b-browser-live-record)
- Browser in its own container DONE incl. B5 live check: PR #144 (ae2ff5f), record PR #145 (7dcbe80), ca-certificates build fix PR #146 (f404597). Dev-verify redeployed from f404597 and verified live (see NOTES 2026-12-09).
- Verify: `npm run typecheck` clean, `npm test` 700 tests / 697 pass / 0 fail / 3 skipped.

## Next step
- This record branch: NOTES (PR #146 + live results) + PLAN B5 tick, then PR+merge it. No other browser-container work remains.

## How to run / test
- `npm run typecheck && npm test`. New secret: `scripts/setup-secrets.sh` creates secrets/browser_token (prod: deploy/production/secrets/browser_token manually, see docs/UPGRADING.md).

## Known / needs user
- Push in this checkout works via git_push tool (no secrets/github_repo_api_key, so askpass recipe cannot run).
- Residual: address guard does not re-check in-page links/redirects; no TTL sweep for browser sessions (close cleans up).
- Dev test data left in dev-verify workspace: folder `browsertest/` with shot-c.png/shot-d.png (live check artifacts; delete only with user approval).
