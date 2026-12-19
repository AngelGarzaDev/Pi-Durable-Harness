# Malformed view frames throw in the client patch store instead of gapping

- **Status:** fixed 2026-12-17
- **Reported:** 2026-12-17 by agent_a (GUI audit G1, narrow message-rendering sweep)
- **Severity:** medium — one malformed frame aborted the message handler instead of triggering the designed resync gap
- **Area:** public/view-patch.js (applyFull/applyPatch)
- **Fixed in:** agent/a-gui-audit

## Symptom

The patch store's contract is "any discontinuity is a gap". Three malformed inputs broke it:

- `applyPatch` with non-array `entries` (for..of over a number) or non-array `droppedIds`
  (`.map` on a string/object) threw TypeError out of the WS message handler.
- `applyFull` mutated conversation/seq/ids first, then `(entries ?? []).forEach` threw on
  non-array entries, leaving a half-rebaselined store.
- A non-integer `fullSeq` was stored as-is; string concatenation made every later patch
  mismatch forever (resync churn with no recovery except another full).
- `applyFull` also retained versions for ids no longer present — unbounded growth over a
  long watch window.

## Fix

Validate before mutating: non-array patch `entries`/`droppedIds` return `{gap:true}`;
`applyFull` treats non-array entries as an empty baseline and normalizes a non-integer seq
to `null` (patches gap until the next well-formed full); versions of absent ids are pruned.

## Tests

- `tests/view-patch-store.test.ts`: malformed patch/full cases + version pruning.
