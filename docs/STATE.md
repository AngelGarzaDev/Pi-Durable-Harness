# STATE (2026-12-05)

agent_b: sidebar × hidden until row hover, placed after the title (branch agent/b-chat-del-hover). Tests: suite passes. Needs a visual check on dev.

## Current task
None in progress. Bash sandbox (bubblewrap, confined chats) merged and deployed to dev.
main = 8efb15f (PRs #45-#50). Dev running from main 8efb15f; healthz ok.
Last live check (claude-haiku-5-5, folder sbx-alpha, one chat): own file read OK, sibling blocked with a [sandbox] hint, ps not found. Script: scripts/live-sandbox-check.mjs.
Fixes this session: #49 explains confined-path failures to the agent; #50 fixed a TypeError the hint call caused in the app's bash tool (info.skipped).

## Done this session (merged)
- PR #45 (agent/a-bash-confine-fix): b1ed48b bash sandbox + fix: no `--proc`, `--dev-bind /dev /dev` (the runner container refuses proc and devpts mounts; every confined bash failed after deploy). Startup probe now runs the same argv as production (`sandboxArgvForDir`).
- PR #46 (agent/a-notes-bwrap): NOTES; restored agent_b bwrap decision notes lost in a merge.
- Suite 430/430 on main at merge time.

## Sandbox limits (accepted, see NOTES 2026-12-05)
- No /proc inside a confined command: ps/pgrep do not work there. Binding the container /proc was rejected: it would list the runner's processes.
- Network is NOT isolated: runner is on `egress` (compose.yaml), and the bwrap argv has no `--unshare-net`, so a confined command can reach the internet. The runner holds no credentials (only runner_token), so the risk is outbound access, not secrets. Closing it (`--unshare-net`) would break any network a tool needs; not decided.

## Next step
1. Nothing blocking. Open decision: add `--unshare-net` to sandboxArgvForDir (see Needs you).
2. After every `docker compose up` on dev, re-run: `docker network connect pi-ssh-test_lab pi-durable-web-portal-1` (else ssh tools fail with DNS error).

## How to run
- npm run typecheck && npm test (about 3 min). Single file: `node --import tsx --test tests/<name>.test.ts`.
- Dev: `docker compose up -d --build`; `curl -s http://127.0.0.1:8787/healthz` returns ok.
- Check the runner probe: `docker compose logs runner | grep -i 'sandbox unavailable'` must be empty.
- Live check: `APP_TOKEN_FILE=secrets/app_token node scripts/live-ssh-check.mjs` (one model call).

## Known
- Flake (not reproduced in 6 runs): tests/preflight.test.ts "repository manifest passes" failed once. See NOTES.
- 36 chat transcripts remain on dev (test chats). No delete API in pi-durable 1.6.0, no delete UI.
- Unverified (user m02552): suspected regression from PR #23 global `[hidden]{display:none !important}` hiding `.keyrow` forms.
- Second model call to prove the tool list drops ssh-lab when switched off was not run.

## Needs you
- DECIDED (user, 2026-12-05): keep outbound network for confined bash. No `--unshare-net`.
- TrueNAS pull+rebuild: dropped by user (m03033).
- Chat transcript cleanup: approve a method (app feature or manual SQL with app stopped).
- PROD_BIND default 0.0.0.0 (user m03033). Set PROD_BIND=127.0.0.1 in deploy/production/.env to keep local.
- Audio URL Save closes dialog (m01255): not reproduced.

## agent_b: Delete chat (PR #41)
- Soft delete (× button per chat, hidden-chats.json, main chat protected). Branch agent/b-delete-chat.
- Bug report "delete button missing": the feature was only on the unmerged branch, so main had no button. Merging PR #41 fixes it; a redeploy is needed to show it on dev.
