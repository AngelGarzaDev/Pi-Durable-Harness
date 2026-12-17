# Bug: Shared-chat-watch drain drops values that arrive mid-drain; stranded queued message waits for a further update

- **Status:** fixed
- **Fixed in:** agent/a-bug-hunt-2026-12-17 (commit e2572c6; src/ws/shared-chat-watch.ts, tests/shared-chat-watch.test.ts)
- **Reported:** 2026-12-17 by agent_a (whole-codebase bug hunt BH1-narrow2 candidate C7; lead-verified in code)
- **Severity:** low — a queued message can sit unsubmitted until some later update happens to arrive
- **Area:** shared chat watch (`src/ws/shared-chat-watch.ts`)

## Symptom

`#drainOnce` guards one drain per chat at a time (per-chat `#draining` set, across entry generations). When a new value flushed while a drain was in flight, the value still built/delivered to sockets but the drain call returned early and the value was forgotten: on settle the marker was simply cleared. If that dropped value was the one carrying a stranded queued message, nothing submitted its `continue` until an unrelated later update arrived — possibly never, until the user acted.

## Evidence

- `src/ws/shared-chat-watch.ts:412` (pre-fix): `if (this.#draining.has(chatId) || entry.stopping) return;` — mid-drain values discarded.
- Settle paths (`:439-442` pre-fix) only cleared the marker; no trailing drain.
- Existing tests (`tests/shared-chat-watch.test.ts` drain-guard tests) sent a fresh `v3` update after settle, so they never pinned whether `v2` drained on its own — they encoded the dropped-value behavior.

## Resolution

`#drainOnce` now records the latest mid-drain value in a per-chat `#drainPending` map (latest-wins, entry-tagged, across generations like `#draining`). Every settle path routes through `finish()`, which clears the marker and, if a pending value exists for a still-current, non-stopping entry, re-drains it once. `#beginStop` drops a stopping entry's own pending (a fresh entry's pending is preserved and trailing-drains on settle). The two existing tests were updated to assert the trailing drain on settle (test was wrong: it pinned the bug); new assertions cover same-generation and cross-generation trailing drains.

Tests: `tests/shared-chat-watch.test.ts` + `tests/chat-state-shared.test.ts` 32/32 pass; typecheck clean.
