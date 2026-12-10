# STATE

## Current (agent_b, branch agent/b-keep-going-default)
- Keep-going default DONE in code+tests+docs: every chat now keeps going for 1 round unless explicitly switched off (see NOTES 2026-12-09). Committed on this branch, NOT yet pushed/merged.
- THREE NEW TODOS (2026-12-09, user requests, not started), all in PLAN.md, unchecked: (1) SWI1-SWI4 sidebar working indicator (existing indicator covers only the open chat); (2) SQ1-SQ4 show steer messages while queued (they sit in pi.inbox but the server never sends it); (3) BN1-BN4 browser notification when the agent needs attention (e.g. ask_user question; v1 may need no server change for the open chat). SWI+SQ docs committed on this branch; BN docs in this commit.
- Uncommitted in this checkout (not mine to commit here): tests/chat-folder.test.ts + tests/folder-rules.test.ts tweaks for the keep-going default (KEEP_GOING_PROMPT tail assertions). Left unstaged — fold into the keep-going branch before pushing it.
- Verify here: keep-going tests 18/18 pass. `npm run typecheck` panics in this sandbox (no /proc for typescript-go) and full `npm test` has 27-31 pre-existing env failures (bwrap/runner, same on clean tree). Re-run typecheck+suite on a normal host before merging.

## Next step
- Push agent/b-keep-going-default (now also carrying the SWI + SQ + BN todos in PLAN.md, plus the uncommitted test tweaks above), open PR, merge once typecheck+suite pass on a normal host. Then start SWI1, SQ1 or BN1 on its own branch when the user asks.

## How to run / test
- `npm run typecheck && npm test` (needs a normal host; this chat container lacks /proc + bwrap).

## Known / needs user
- Android work: committed in worktree .tmp-android-wt as 1eb9025 (agent/b-android-mcp); duplicate stash@{0} "android-wip-agent_b-before-keepgoing-default" left in place in this repo. Do not pop it onto other branches.
- Push works via git_push tool (no secrets/github_repo_api_key in this checkout).
- Dev test data: folder `browsertest/` in dev-verify workspace (delete only with user approval).
