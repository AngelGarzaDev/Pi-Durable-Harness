# STATE (pi-durable-web, branch agent/a-billion-context-port)

## Current
- Port of billion-context to Pi Durable. Phases 1-2 (per user m00099). Plan: docs/PLAN.md "Plan: billion-context port"; design: docs/BILLION-CONTEXT-PORT.md.
- Done: BC1 parser, BC2 tool pairs + turn integrity, BC3 extension shell with per-chat switch, BC4 refs + folds (Durable edits), BC5 tools compress/decompress/acp_status, BC6 compaction off when folding is on, BC7 search_context + automatic nudge (rules and protected ranges deferred, see PLAN/NOTES), BC8 UI switch, fold lines and credit (deployed, healthz ok).
- Suite: 478/478, `npm run typecheck` clean.

## Next step (BC9)
- Live check with claude-haiku-5-5 (context limit <= 100000): one compress + next answer; record cost in NOTES. Then BC10 docs and PR/merge.

## How to run
- `npm run typecheck && npm test` (node --import tsx --test tests/*.test.ts).
- Single file: `node --import tsx --test tests/bc-tools.test.ts`.

## Known failures
- Earlier transient failures in the suite (2 once, clean on rerun, m00 notes in NOTES.md).
- Workspace test files s1.txt–s3.txt, turnlimit.txt, turn-test.txt: do not delete without approval.

## Needs you
- Nothing blocking. Live haiku tests not yet run for billion-context (none needed so far).
