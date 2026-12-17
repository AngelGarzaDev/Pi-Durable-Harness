# Bug: Turn-limit judge segment reads only one 1000-entry page; long tool-heavy rounds lose the real request

- **Status:** fixed
- **Fixed in:** agent/a-bug-hunt-2026-12-17 (src/agent/turn-limit.ts collectTurnLimitSegment paging; tests/turn-limit.test.ts)
- **Reported:** 2026-12-17 by agent_a (whole-codebase bug hunt BH2 suspect S2, confirmed by lead read)
- **Severity:** low — on very long rounds the judge sees an empty request and a truncated segment, and continuation counting is page-bound
- **Area:** turn-limit host loop (`src/agent/turn-limit.ts`, `fetchSegment`)

## Symptom

`fetchSegment` reads a single newest-1000-entries page. If more than 1000 entries precede the last real (non-continuation) user message — reachable in a long tool loop — the scan never reaches that message: `requestText` stays `""`, `boundaryId` stays undefined, the judge prompt is built from an empty request, and `countContinues` miscounts within the page. This is the same shape as BUG-06 (keep-going page-back), fixed there by paging to 10,000 entries but not here.

## Evidence

- `src/agent/turn-limit.ts:238`: one `conv.entries({ order: "descending" }, 1000, undefined, context)` call, no cursor follow.
- Consumers: `requestText` → judge prompt (`:286`), `userTextsNewestFirst` → `countContinues` (`:306,334`).
- Precedent fix: `src/agent/keep-going-hook.ts:64-72` `collectUserTextsNewestFirst` pages with a cursor (200×50 cap) until a non-continuation user text is found.

## Cause / open suspects

The segment scan shares the pre-BUG-06 single-page assumption.

## Verification plan

Unit test the extracted paging collector with a fake page source: boundary beyond the first page still yields the real `requestText`, the full segment since the boundary, and correct leading-continuation count; history exhaustion and the 10,000-entry cap terminate cleanly. Fix: page descending with cursor (200×50, mirroring keep-going) until the boundary is found.

## Resolution

Fixed: `fetchSegment` now delegates to exported `collectTurnLimitSegment`, which pages transcript entries 200 at a time (bounded 200 pages, mirroring keep-going-hook collectUserTextsNewestFirst) until the latest real user message boundary is found, instead of a single 1000-entry page that silently missed the boundary in long transcripts. Regression test pages 1200 newer entries before a continuation + real request and asserts requestText/boundary/messages/countContinues. Suites: tests/turn-limit.test.ts + tests/turn-limit-loop.test.ts 16/16 pass; typecheck pass.
