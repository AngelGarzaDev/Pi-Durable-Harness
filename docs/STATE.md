# STATE (2026-12-05)

## Current task
Per-folder confinement (PLAN C1-C6) is complete and pushed. PR #36 is open, clean and mergeable against main.
Waiting for: merge of PR #36 (merge commit). No merge tool is available to agent_b; a person merges it on GitHub.

## Done
- Each portal host is an MCP server `ssh-<host>` with tool `mcp__ssh-<host>__remote_exec` (host fixed by the server). src/mcp.ts.
- Per-folder `enabledMcp` allowlist; new folders start with `[]`. src/workspace-config.ts, src/server.ts.
- Tests: tests/ssh-hosts.test.ts (new), tests/portal-mcp.test.ts, tests/workspace-config.test.ts. Suite 373/373.
- Upgrade safety (PR #22): preflight script, fail-fast portal, APP_BIND default now 0.0.0.0 (see NOTES 2026-12-05), docs/UPGRADING.md.
- Dev: app/portal/runner healthy, healthz ok. Dev test folders sshcheck* removed.
- htpc: /tmp/truenas/portal_key.pub deleted.

## Next step
1. Merge agent/a-docs-cleanup (PR, merge commit) after typecheck and test pass.
2. Goal 13.5 still partial: run remote_exec from a chat on ssh-lab (test target) and confirm the tool disappears when switched off. Needs a model call (claude-haiku-5-5 only; record cost in NOTES).
3. Decide how to remove old chat transcripts (see NOTES 2026-12-05 cleanup).

## How to run
- npm run typecheck && npm test (about 3 min). Single file: `node --import tsx --test tests/ssh-hosts.test.ts`.
- Dev: `docker compose up -d --build`; `curl -s http://127.0.0.1:8787/healthz` returns ok.
- Chat data (dev): app container /data (chats.json titles, chat-folders.json, workspace-config.json, session.sqlite).

## Known
- 36 chat transcripts remain on dev, including test chats. No delete API in pi-durable 1.6.0 and no delete UI in the app.
- Test workspace files s1.txt–s3.txt, turnlimit.txt, turn-test.txt are already gone from /workspace.
- Goal 13.5 partial (see PLAN).

## Open investigation (user m02552, 2026-12-05)
- Suspected regression from agent b commit 23048de (PR #23): global `[hidden]{display:none !important}` in public/index.html.
- Findings: only the two `.keyrow` forms (#portalreauth, #secretsform) had an author display rule, so they are now hidden until JS shows them. Previously they were always visible. Their JS gating (app.js ~1104-1105, ~1011) is the intended design. tests/update-bar.test.ts passes.
- Not yet verified in a logged-in browser (login needs the token; do not type it into transcript).
- Goal 13.5 live check still NOT run (needs a claude-haiku-5-5 call).

## Needs you
- Chat transcript cleanup: approve a method (feature in the app, or manual SQL with the app stopped).
- Host-name rule message wording: kept the default.
- Audio URL Save closes dialog (m01255): not reproduced.
- Older agent_b STATE content was replaced by this file.

## agent_b: Allow always for pushes (PR #29) — fixed by agent_a 2026-12-05: main always asks, grant saved after delivery, checkbox revert, tests 378/378
- Per-chat "Pushes without asking" switch (push-allow.json, fail closed). Card choice "Allow always for this chat" (approve only). Re-auth + audit. PLAN AA1.
- Review r2 fixes (agent_b, 2026-12-05): per-chat id asserted, grantAfterDecision pure fn + tests, push-allow broadcast to all tabs of a chat (see NOTES).
- Branch agent/b-push-allow-always-v2 (a63964e). Supersedes PR #27 (old branch not fast-forwardable; not force-pushed).
- GitHub permissions fixed by user; PR #29 open and mergeable clean.
- Next: merge PR #29 with a merge commit (user or agent_b), close #27. Host redeploy of update-bar fix + this change still needs the user (`docker compose up -d --build`).
- APP_BIND defaults to 0.0.0.0 again (user m02610). Set APP_BIND=127.0.0.1 in .env to keep local.

## Update 2026-12-05 (agent_a)
- Merged to main: PR #29 Allow always (fe0e168), PR #34 NOTES (merge), PR #35 github_merge only into non-main branches, pinned to sha (7c0f2b8). Closed #27 and #31 (superseded).
- Open: PR #36 (agent_b, workspace confinement), not ours.
- Waiting on user: goal 13.5 live check (one claude-haiku-5-5 call, needs OK); TrueNAS pull+rebuild for 502 fix (needs OK); 36 old test chats (no delete API); PROD_BIND default in deploy/production.

## Update 2026-12-05 (agent_a, later)
- github_merge may now merge into main (owner decision 31 revised, user m02877). Gates: pinned head sha, clean mergeable_state, no forks. No approval card. Merged PR #38 (merge commit on main, head 4c087cb). Suite 425/425 on main.
- Open: 13.5 live SSH check (needs one claude-haiku-5-5 call, user OK); TrueNAS pull+rebuild for the 502 fix (user OK); 36 old test chats (no delete API); PROD_BIND default in deploy/production.

## agent_b: Delete chat (soft delete), PR #41
- Branch agent/b-delete-chat: hidden-chats.json, × button in sidebar, WS "delete", main chat protected. Tests incl. tests/delete-chat-ws.test.ts.
- PR #41 was conflicted with main; merged origin/main into the branch (resolved docs only). Waiting for merge to main.
- Hard delete of transcripts still needs user confirmation.
