# STATE (handoff)

## Current task
Billion-context port to Pi Durable (user request m00001). Branch `agent/a-billion-context-port`. Design: docs/BILLION-CONTEXT-PORT.md. Plan: docs/PLAN.md "Plan: billion-context port".
Decisions (user m00099, m00104): phases 1-2; on by default per chat, can be turned off; replaces Durable compaction; licence attribution accepted; block ops deferred.

## Done on this branch
- BC1: src/billion-context/parse-compress-input.ts ported from kernel (MIT). Tests tests/bc-parse.test.ts (10 pass).
- BC2: src/billion-context/tool-pairs.ts, turn-integrity.ts. Tests tests/bc-integrity.test.ts (8 pass).

## BC3 done (2026-12-05)
- Extension shell + per-chat switch (settings.json billionContext). Suite 457/457.

## Next step (BC4)
- Port refs.ts/render-refs.ts; defineDoc bc.folds (fork asOf); beforeRequest view builder; tests/bc-view.test.ts. Compaction still on until BC6.
- Old next-step list below is historical.

## Next step (old)
- Next: BC3 (extension shell, defineDoc bc.folds fork "asOf") and BC4 (beforeRequest view; port refs.ts/render-refs.ts here).

## How to run
- `npm run typecheck && npm test` (test runner: node --test tests/*.test.ts via tsx).
- Single file: `node --import tsx --test tests/bc-parse.test.ts`.

## Known failures
- None on this branch.

## Needs you
- Block operations (acp_retire/acp_restore/acp_rewrite): deferred by you; absorb and cache report not in scope.

## Blocked
- None.
