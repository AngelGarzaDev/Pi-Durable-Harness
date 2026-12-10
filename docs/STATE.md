# STATE

## Current (agent_b, branch agent/b-android-mcp)
- Android Gradle MCP A1–A3 done in worktree .tmp-android-wt, committed on agent/b-android-mcp: Dockerfile SDK/JDK pins, src/android.ts, mcp internet plumbing, harness/server opt-in, tests/android.test.ts + runner-image pins + mcp-ws fix, README/DESIGN/NOTES/PLAN.
- Main checkout is concurrently on agent/b-keep-going-default (other session) — do not checkout/stash there without checking stash list. Android stash@{1} applied in the worktree; keep-going stash is separate.

## Next step
- A4: dev-verify stack deploy via SSH (own labeled stack, never harness/prod), live fixture-app assembleDebug via the model, healthz ok. Record stack/commit in NOTES. Then typecheck on TrueNAS (this container's tsc panics on /proc/self/exe) + PR/merge per WORKFLOW.md.

## How to run / test
- In .tmp-android-wt: `node --import tsx --test tests/android.test.ts tests/runner-image.test.ts tests/mcp-ws.test.ts tests/rea.test.ts` (16/16). Full `npm test`: 30 pre-existing runner-spawn fails in this container. `npm run typecheck` panics here — run on TrueNAS.

## Known / needs user
- A4 deploy needs TrueNAS SSH (mcp__ssh-truenas__remote_exec, sudo docker). Never touch harness pi-durable-web-{app,runner,portal}-1 or prod.
- Test data s1.txt–s3.txt, turnlimit.txt, turn-test.txt in workspace DB — do not delete without approval.
