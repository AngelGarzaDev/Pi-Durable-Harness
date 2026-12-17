# Bug: delegate_wait / delegate_cancel go blind after 100 background runs in one chat

- **Status:** open
- **Reported:** 2026-12-17 by agent_a (whole-codebase bug hunt BH2)
- **Severity:** low — wait/cancel silently fail for older still-running delegates; the run continues to its deadline regardless
- **Area:** background delegates (`src/extensions/delegate/tool.ts`), `findAnchor`

## Symptom

`delegate_wait` and `delegate_cancel` locate a background run by scanning the chat's anchor tasks, newest first — but only the newest 100. In a chat with more than 100 lifetime background delegates, an older run that is still executing cannot be found: wait reports not-found and cancel reports "Nothing was cancelled" while the child keeps running to its 10-minute deadline (its reporter still delivers afterwards).

## Evidence

- `src/extensions/delegate/tool.ts:249`: `tx.scanTasks({ kind: DELEGATE_ANCHOR_TASK, conversationId, order: "descending" }, 100)` — single page, no cursor follow.
- The installed `scanTasks` returns a `Page` with a `next` cursor (`node_modules/@earendil-works/pi-durable/dist/types.d.ts:778-786,955`), so paging is available.
- No test covers the cap (`tests/delegate-tool.test.ts`).

## Cause / open suspects

`findAnchor` treats the newest-100 page as the whole registry instead of following the scan cursor until the run is found or the scan ends.

## Verification plan

Test with a fake scanTasks paging >100 anchors where the target run is beyond the first page: wait/cancel find it. Fix: page through `scanTasks` cursors (bounded) until found or exhausted.
