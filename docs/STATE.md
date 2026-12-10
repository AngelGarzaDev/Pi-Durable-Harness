# STATE

## Current (agent_b, branch agent/b-keep-going-default)
- Keep-going default DONE in code+tests+docs: every chat now keeps going for 1 round unless explicitly switched off (see NOTES 2026-12-09). Committed on this branch, NOT yet pushed/merged.
- NEW TODO (2026-12-09, user request, not started): sidebar working indicator — chats with an agent currently working should show an indicator near the chat name. Added to PLAN.md as SWI1-SWI4 (unchecked). Scoped: existing WI indicator covers only the open chat; chatList() has no working state for other chats. First step SWI1 is a spike on how to learn a non-open chat's working state.
- Verify here: keep-going tests 18/18 pass. `npm run typecheck` panics in this sandbox (no /proc for typescript-go) and full `npm test` has 27-31 pre-existing env failures (bwrap/runner, same on clean tree). Re-run typecheck+suite on a normal host before merging.

## Next step
- Push agent/b-keep-going-default (now also carrying the SWI todo in PLAN.md), open PR, merge once typecheck+suite pass on a normal host. Then start SWI1 on its own branch agent/b-sidebar-working-indicator when the user asks.

## How to run / test
- `npm run typecheck && npm test` (needs a normal host; this chat container lacks /proc + bwrap).

## Known / needs user
- Android work: committed in worktree .tmp-android-wt as 1eb9025 (agent/b-android-mcp); duplicate stash@{0} "android-wip-agent_b-before-keepgoing-default" left in place in this repo. Do not pop it onto other branches.
- Push works via git_push tool (no secrets/github_repo_api_key in this checkout).
- Dev test data: folder `browsertest/` in dev-verify workspace (delete only with user approval).
