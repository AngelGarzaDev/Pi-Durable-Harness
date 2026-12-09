# STATE

## Current (agent_b, branch agent/b-browser-container-record)
- Browser in its own container MERGED: PR #144 (head 449a412e4573a3fe343de47e313d4b73eeb1b6ea) into main as ae2ff5fb44abdf2e53735201a3436ba14edefa66. B1-B4 done; PR+merge part of B5 done.
- Verify on rebased head: `npm run typecheck` clean, `npm test` 700 tests / 697 pass / 0 fail / 3 skipped (one transient 696/1 rerun green, see NOTES 2026-12-09).

## Next step
- This record branch: NOTES merge entry + PLAN B5 note, then PR+merge it. Remaining B5: live dev-verify stack deploy (project pi-durable-web-dev-verify, never harness pi-durable-web-{app,runner,portal}-1 or prod) + confined-chat check (example.com screenshot + two-chat isolation) when docker/TrueNAS access is available.

## How to run / test
- `npm run typecheck && npm test`. New secret: `scripts/setup-secrets.sh` creates secrets/browser_token (prod: deploy/production/secrets/browser_token manually, see docs/UPGRADING.md).

## Known / needs user
- Push in this checkout works via git_push tool (no secrets/github_repo_api_key, so askpass recipe cannot run; git_push used for PR #144 and this record branch).
- Residual: address guard does not re-check in-page links/redirects; no TTL sweep for browser sessions (close cleans up).
