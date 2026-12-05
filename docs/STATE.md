# STATE (2026-12-05)

agent_a: branch agent/a-threads-live. Message threads on by default, with a tool-change thinking guard.

## Current task
Merge agent/a-threads-live into main (PR, merge commit) after typecheck and tests pass on the branch.

## What was built (this branch)
- Threads on by default (src/message-threads.ts; rollback PI_MESSAGE_THREADS=off). Tests: tests/threads-tools.test.ts (fake endpoint).
- Mid-chat tool change caused HTTP 400 "Invalid signature in thinking block". Fix: dropThinkingBeforeToolChange / withToolChangeThinkingGuard (src/harness.ts). Tests: tests/thinking-guard.test.ts.
- Live: scripts/threads-long-live.mts passes (14 turns, tool added mid-chat, idle 360s expiry via 404 replay, restart). Notes in docs/NOTES.md (2026-12-05 sections).

## How to run
- npm run typecheck && npm test
- Live (paid, haiku only): ANTHROPIC_API_KEY="$(cat secrets/anthropic_api_key)" node --import tsx scripts/threads-long-live.mts, then --resume.

## Known / open
- 429 on haiku (500k ITPM) cause still unknown; needs Anthropic console.
- Threads: no measured token saving (input counts identical); latency only. ZDR not eligible.
- Not deployed to docker yet.

## Needs you
- Prod runner bash refused: deploy/production/compose.yaml lacks seccomp=unconfined (see docs/NOTES.md 2026-12-05 prod bash entry).
