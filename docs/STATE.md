# STATE (handoff)

## Current task
Billion-context port to Pi Durable (user request m00001). Branch `agent/a-billion-context-port`. Design: docs/BILLION-CONTEXT-PORT.md. Plan: docs/PLAN.md "Plan: billion-context port".
Decisions (user m00099, m00104): phases 1-2; on by default per chat, can be turned off; replaces Durable compaction; licence attribution accepted; block ops deferred.

## Done on this branch
- BC1: src/billion-context/parse-compress-input.ts ported from kernel (MIT). Tests tests/bc-parse.test.ts (10 pass). Suite 444/444, typecheck clean.

## Next step
- BC2: tool-pair and turn-integrity checks (kernel tool-pairs.ts 91 lines, turn-integrity.ts 261 lines) into src/billion-context/, tests tests/bc-integrity.test.ts.
- Then BC3 (extension shell, defineDoc bc.folds fork "asOf") and BC4 (beforeRequest view; port refs.ts/render-refs.ts here).

## How to run
- `npm run typecheck && npm test` (test runner: node --test tests/*.test.ts via tsx).
- Single file: `node --import tsx --test tests/bc-parse.test.ts`.

## Known failures
- None on this branch.

## Needs you
- Block operations (acp_retire/acp_restore/acp_rewrite): deferred by you; absorb and cache report not in scope.

## Blocked
- None.
