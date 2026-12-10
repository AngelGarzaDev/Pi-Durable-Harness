# STATE

## Current (agent_b, branch agent/b-keep-going-default)
- Keep-going default (on, 1 round, unless explicitly off) verified green on TrueNAS at 83aec00: typecheck clean, targeted 48/48, full suite 702/690 pass/0 fail/12 skipped. Ready to merge PR #148.
- This branch also carries 3 docs-only PLAN todos (SWI, SQ, BN) from earlier user requests — noted in PR body.

## Next step
- Push these docs, merge PR #148 with the verified head sha, then start SWI1/SQ1/BN1 on their own branch when the user asks. Do not touch harness or llama_cpp containers.

## How to run / test
- Targeted: node --import tsx --test tests/chat-folder.test.ts tests/folder-rules.test.ts tests/keep-going*.test.ts
- Full: npm run typecheck && npm test on a normal host (chat container lacks /proc + bwrap); TrueNAS node:24 one-off with cp -a /src/. /w/ works.

## Known / needs user
- Android work: committed in worktree .tmp-android-wt as 1eb9025 (agent/b-android-mcp); stash@{0} duplicate left in place. Do not pop onto other branches.
- .tmp-android-wt/ is untracked in this checkout — never commit it.
