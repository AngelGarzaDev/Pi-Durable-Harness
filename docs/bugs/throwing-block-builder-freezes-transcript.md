# One throwing block builder freezes the whole transcript

- **Status:** fixed 2026-12-17
- **Reported:** 2026-12-17 by agent_a (GUI audit G1, narrow message-rendering sweep)
- **Severity:** medium — a single builder throw aborted render() before reconcile/prune/scroll, freezing the transcript on every subsequent render
- **Area:** public/block-cache.js (createBlockCache.get), public/app.js render()
- **Fixed in:** agent/a-gui-audit

## Symptom

`blockCache.get` let a builder throw propagate. In `render()` that skipped
`reconcileChildren`, `blockCache.prune`, and the scroll restore, and every later render
rebuilt the same block and rethrew — the transcript froze until the offending entry changed.

## Fix

`createBlockCache.get` catches builder throws, logs `console.warn` with the block key, stores
nothing (so the next render retries), and returns null. `render()` already skipped falsy run
blocks; the entry-box call site now does the same. Also in this pass: `reconcileChildren`
removes stale `childNodes` (not just element `children`) so a text/comment anchor cannot
stale the cursor, and the follow flag is recomputed on window resize / details toggle
(`followAfterResize` in public/scroll-follow.js), which previously left it stale because
layout changes fire no scroll event.

## Tests

- `tests/block-cache.test.ts`: throwing builder isolation + retry; leading non-wanted node removal.
- `tests/scroll-follow.test.ts`: followAfterResize cases.
