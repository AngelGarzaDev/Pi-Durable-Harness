# STATE

## Current (agent_b, branch agent/b-keep-going-default)
- Keep-going default (on, 1 round, unless explicitly off) is implemented, PR #148 open at 9405514. Folder-test fix committed locally this session: tests/chat-folder.test.ts + tests/folder-rules.test.ts now allow/assert KEEP_GOING_PROMPT after folder rules; targeted run 48/48 pass locally.
- This branch also carries 3 docs-only PLAN todos (SWI, SQ, BN) from earlier user requests — called out in PR body; keep or split at merge time as the user prefers.
- NOT yet done: push this branch (test fix + docs), then TrueNAS verification (typecheck + full suite on a plain node:24 container from the pushed commit) before merging PR #148.

## Next step
- Commit test fix + NOTES, push via git_push, verify on TrueNAS (node:24, cp -a /src/. /w/), update PR #148 body, merge when green. Do not touch harness or llama_cpp containers.

## How to run / test
- Targeted: node --import tsx --test tests/chat-folder.test.ts tests/folder-rules.test.ts tests/keep-going*.test.ts
- Full: npm run typecheck && npm test on a normal host (chat container lacks /proc + bwrap).

## Known / needs user
- Android work: committed in worktree .tmp-android-wt as 1eb9025 (agent/b-android-mcp); stash@{0} duplicate left in place. Do not pop onto other branches.
- .tmp-android-wt/ is untracked in this checkout — never commit it.
