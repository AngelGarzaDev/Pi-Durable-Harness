# STATE (2026-12-05)

## Current task
None in progress. Last finished: goal 13.5 live SSH check PASS (PR #42, merged d4c8cf1).
main = d4c8cf1 (plus this docs PR), clean. typecheck exit 0, npm test 425/425.

## Done (recent, all merged to main)
- Per-host SSH toggle: each portal host is MCP server `ssh-<host>`; folder `enabledMcp` allowlist, new folders `[]`. src/mcp.ts, src/workspace-config.ts, src/server.ts.
- 13.5 live check PASS: remote_exec on lab returned `f994709147ad`, exit 0. Script scripts/live-ssh-check.mjs. One claude-haiku-5-5 call (~$0.01 est.).
- github_merge may merge into main (decision 31 revised, PR #38): gates pinned head sha, clean, no forks; no approval card.
- PR #36 folder confinement (agent_b) merged 7fd9511. PR #29 Allow always merged fe0e168.
- Test flake fixed (PR #40): tests/helpers/free-port.ts freePort() replaces random port ranges in 21 files.
- APP_BIND default 0.0.0.0 (PR #33, fixes TrueNAS 502 once deployed).

## Next step
1. Nothing blocking. Ask user before TrueNAS pull+rebuild (502 fix on main, not deployed there).
2. After every `docker compose up` on dev, re-run: `docker network connect pi-ssh-test_lab pi-durable-web-portal-1` (else ssh tools fail with DNS error).

## How to run
- npm run typecheck && npm test (about 3 min). Single file: `node --import tsx --test tests/<name>.test.ts`.
- Dev: `docker compose up -d --build`; `curl -s http://127.0.0.1:8787/healthz` returns ok.
- Live check: `APP_TOKEN_FILE=secrets/app_token node scripts/live-ssh-check.mjs` (one model call).

## Known
- 36 chat transcripts remain on dev (test chats). No delete API in pi-durable 1.6.0, no delete UI.
- Test workspace files s1.txt-s3.txt, turnlimit.txt, turn-test.txt already gone from /workspace.
- Unverified (user m02552): suspected regression from PR #23 global `[hidden]{display:none !important}` hiding `.keyrow` forms (#portalreauth, #secretsform). Not checked in a logged-in browser.
- Second model call to prove the tool list drops ssh-lab when switched off was not run (reply shows disabled:true).

## Needs you
- Approve TrueNAS pull+rebuild for the 502 fix.
- Chat transcript cleanup: approve a method (app feature or manual SQL with app stopped).
- PROD_BIND default in deploy/production still 127.0.0.1; decide if it should be 0.0.0.0.
- Host-name rule message wording: kept the default.
- Audio URL Save closes dialog (m01255): not reproduced.
