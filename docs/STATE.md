# STATE

## Current (agent_b, branch agent/b-android-mcp)
- Android MCP A1-A4 DONE: commits 1eb9025 + ddd5a77 on agent/b-android-mcp, pushed. TrueNAS dev-verify at ddd5a77 (project pi-durable-web-dev-verify, 18787) healthy, typecheck clean, targeted 16/16, live fixture assembleDebug via gradle_build produced app-debug.apk. Awaiting PR + merge per WORKFLOW.md.

## Next step
- Open PR agent/b-android-mcp -> main, merge with merge commit (pinned head sha), record PR/merge sha in NOTES, clean up .tmp-android-wt worktree + drop android stash only after merge verified. Main checkout is on agent/b-keep-going-default (other session) - do not touch its working tree.

## How to run / test
- Worktree .tmp-android-wt: node --import tsx --test tests/android.test.ts tests/runner-image.test.ts tests/mcp-ws.test.ts tests/rea.test.ts (16/16). Typecheck must run on TrueNAS via docker node:24-slim (this container tsc panics on /proc/self/exe; TrueNAS host has no npm).

## Known / needs user
- Dev fixture /workspace/androidfixture + /workspace/.android-home in dev-verify runner volume are test data - do not delete without approval. Test files s1.txt-s3.txt etc in workspace DB - do not delete without approval.
- Never touch harness pi-durable-web-{app,runner,portal}-1 or prod.
