# Unguarded localStorage.setItem breaks app.js handlers when storage is blocked or full

- **Status:** fixed
- **Fixed in:** agent/a-gui-audit
- **Severity:** HIGH (GUI correctness)

## Symptom

`localStorage.setItem` throws when storage is blocked (site-data/cookie settings, private
mode) or full (quota). Nine call sites in `public/app.js` were unguarded, unlike the six
sites that already wrapped the same call in try/catch ("storage may be blocked"). A throw
aborted the rest of the handler:

- folder collapse/expand toggles (app.js:1543, 1754): in-memory set already toggled, but
  `renderChats()` never ran — the tree visibly did not respond.
- chat open (app.js:1946): `collapsed.delete(folder)` + bare `setItem` ran before the
  title/subagent/instructions/folder/focus updates, so opening a chat in a collapsed
  folder could leave the header stale.
- folder rename (app.js:2152-2153): throw skipped the "renamed" status messages.
- notify toggle (app.js:2492, 2496, 2544): throw skipped the permission flow, the
  unsupported-browser warning, and the enable toast + pending-notification flush.
- debug-metrics toggle (app.js:1809): throw skipped the readout refresh.

## Fix

Added `tryLocalSet(key, value)` to `public/storage-parse.js` next to `tryLocalGet`:
try/catch around `localStorage.setItem`, returns whether the write landed, never throws.
The nine sites in `public/app.js` now persist through it (state has already mutated
in-memory by then, so persistence stays best-effort and the handler continues). The six
already-guarded sites are unchanged.

## Tests

- `tests/storage-parse.test.ts`: `tryLocalSet` returns false instead of throwing when
  storage is unavailable (Node bare), plus source pins that app.js uses `tryLocalSet`
  for the collapsed/expanded/pdw.debug/pdw.notify writes and no bare
  `localStorage.setItem` remains for those keys.
- `tests/view-metrics.test.ts`: pin updated to the `tryLocalSet("pdw.debug", ...)` form.
