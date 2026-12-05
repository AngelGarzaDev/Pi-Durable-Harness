# STATE (2026-12-05)

## Current task
Goal 13: per-host SSH MCP toggles and folder defaults (user m02073). Code, tests, docs and live check are done.
Branch: agent/a-ssh-toggle (commit 752d6e0). Next: push, PR, merge.

## Done
- Each portal host is an MCP server `ssh-<host>` with tool `mcp__ssh-<host>__remote_exec` (host fixed by server). src/mcp.ts.
- Per-folder `enabledMcp` allowlist; new folders start with `[]` (set on first chat). src/workspace-config.ts, src/server.ts.
- Tests: tests/ssh-hosts.test.ts (6, new); tests/portal-mcp.test.ts and tests/workspace-config.test.ts updated. Suite 373/373.
- Docs: docs/UPGRADING.md (rename, folder default), docs/DESIGN.md, docs/NOTES.md (2026-12-05 entries), docs/PLAN.md goal 13.
- Upgrade safety (PR #22, merged b8235fc): preflight, fail-fast portal, LAN-safe defaults, UPGRADING.md.
- Dev redeployed (docker compose up -d --build): app/portal/runner healthy; healthz ok.
- Live check on dev (no model calls): see NOTES.

## Next step
1. Push agent/a-ssh-toggle via the /tmp askpass recipe (AGENTS.md); delete the script after.
2. Open PR into main, merge with a merge commit after typecheck+test on the branch.
3. Record push/PR in docs/NOTES.md (no token).

## How to run
- npm run typecheck && npm test (about 3 min). Single file: `node --import tsx --test tests/ssh-hosts.test.ts`.
- Dev: `docker compose up -d --build`; `curl -s http://127.0.0.1:8787/healthz` → ok.

## Known / to clean up (need user OK)
- Test folders on dev chat data: sshcheck80183, sshcheck3317, sshcheck29031 (created by the live check). Not deleted.
- Older test data: s1.txt–s3.txt, turnlimit.txt, turn-test.txt in workspace.
- /tmp/truenas/portal_key.pub on htpc holds the dev portal public key; delete when convenient.

## Needs you
- Host-name rule message wording: kept the default.
- Audio URL Save closes dialog (m01255): not reproduced.
- Upgrade note for LAN users: APP_BIND now defaults to 127.0.0.1 (docs/UPGRADING.md).
- Older agent_b STATE content was replaced by this file.

## agent_b: Allow always for pushes (PR #29) — fixed by agent_a 2026-12-05: main always asks, grant saved after delivery, checkbox revert, tests 378/378
- Per-chat "Pushes without asking" switch (push-allow.json, fail closed). Card choice "Allow always for this chat" (approve only). Re-auth + audit. PLAN AA1.
- Review r2 fixes (agent_b, 2026-12-05): per-chat id asserted, grantAfterDecision pure fn + tests, push-allow broadcast to all tabs of a chat (see NOTES).
- Branch agent/b-push-allow-always-v2 (a63964e). Supersedes PR #27 (old branch not fast-forwardable; not force-pushed).
- GitHub permissions fixed by user; PR #29 open and mergeable clean.
- Next: merge PR #29 with a merge commit (user or agent_b), close #27. Host redeploy of update-bar fix + this change still needs the user (`docker compose up -d --build`).
