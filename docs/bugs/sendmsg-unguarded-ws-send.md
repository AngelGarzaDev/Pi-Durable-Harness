# Bug: sendMsg throws while the socket is CONNECTING (unguarded ws.send)

- **Status:** fixed
- **Fixed in:** agent/a-bug-hunt-2026-12-17
- **Reported:** 2026-12-17 by agent_a (whole-codebase bug hunt BH4 suspect, confirmed by lead read)
- **Severity:** low — clicks during (re)connect throw into the handler and die mid-action instead of being dropped cleanly
- **Area:** browser WS send path (`public/api.js`, `sendMsg`), callers across `public/app.js`

## Symptom

`sendMsg` dereferences `appState.ws.send(...)` with no readyState check. While the socket is CONNECTING, `WebSocket.send` throws `InvalidStateError`, which propagates into whatever click/submit handler called `sendMsg` — the handler dies at that point (UI updates ordered after the send never run, e.g. drawer-close/send sequences in app.js). While CLOSED the frame is silently dropped, so behaviour differs by timing. The promise transport (`wsRequester`/`ws-request.js`) already catches transport throws; the fire-and-forget path does not.

## Evidence

- `public/api.js:14-16`: `appState.ws.send(JSON.stringify(...))` unguarded; `appState.ws` starts undefined (`state.js` appState) until `connect()` assigns it.
- Unguarded callers everywhere, e.g. `app.js:708,718` (Open/Cancel buttons), `:2262` (submit), `:3374` (Stop).
- Contrast `public/ws-request.js:39-44`, which catches transport throws and rejects cleanly.

## Cause / open suspects

`sendMsg` assumes an OPEN socket; nothing enforces it during the CONNECTING window at page load or during reconnect backoff.

## Verification plan

Source/behaviour pin: `sendMsg` no-ops unless `readyState` is OPEN (1), never throws for undefined/CONNECTING/CLOSED sockets. Dropped-while-connecting is the existing CLOSED behaviour; reconnect resync restores UI state and the user re-sends.

## Resolution

Fixed on `agent/a-bug-hunt-2026-12-17`: `public/api.js` `sendMsg` is a no-op unless `appState.ws.readyState === 1` (OPEN literal, no WebSocket global); the wsRequester sender is guarded the same way. Source-pinned in `tests/storage-parse.test.ts`.
