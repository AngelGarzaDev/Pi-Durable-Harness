# STATE (pi-durable-web, branch agent/a-billion-context-port)

## Current
- Port of billion-context to Pi Durable. Phases 1-2 (per user m00099). Plan: docs/PLAN.md "Plan: billion-context port"; design: docs/BILLION-CONTEXT-PORT.md.
- Done: BC1 parser, BC2 tool pairs + turn integrity, BC3 extension shell with per-chat switch, BC4 refs + folds (Durable edits).
- Suite: 462/462, `npm run typecheck` clean.

## Next step (BC5)
- Tools compress, decompress, acp_status via defineTool in src/billion-context/extension.ts. compress calls planFold and submits the draft as a write (Conversation.submit {type:"write", entry}). Tests with faux provider (tests/bc-tools.test.ts).
- Compaction still on (BC6 turns it off).

## How to run
- `npm run typecheck && npm test` (node --import tsx --test on tests/*.test.ts).
- Single file: `node --import tsx --test tests/bc-view.test.ts`.

## Known failures
- Earlier transient failures in the suite (2 once, clean on rerun, m00 notes in NOTES.md).
- Workspace test files s1.txt–s3.txt, turnlimit.txt, turn-test.txt: do not delete without approval.

## Needs you
- Nothing blocking. Live haiku tests not yet run for billion-context (none needed so far).
