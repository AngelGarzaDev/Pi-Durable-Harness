# Discarded panel-save rejections leave pending statuses stuck forever

- **Status:** fixed 2026-12-17
- **Reported:** 2026-12-17 by agent_a (GUI audit G1, composer/settings sweep)
- **Severity:** medium-high — transport failures (timeout/socket drop) on settings saves were silent; "Saving…" statuses stuck, optimistic toggles lied, a stuck audioSaving flag ate the next unrelated error, and the schedule form erased the prompt before the server answered
- **Area:** public/app.js (all wsRequester panel saves), public/ws-request.js (settle), public/api.js (sendMsg)
- **Fixed in:** agent/a-gui-audit

## Symptom

33 panel-save sites ended in `.catch(() => {})`. A transport rejection (30s timeout, socket
close) produces no server reply, so nothing cleared the pending status, nothing told the
user, and:

- the schedule form cleared its text (and the "Adding…" status) synchronously, losing the
  prompt on any failure;
- chat-panel toggles stayed flipped offline with no revert;
- `audioSaving=true` was cleared only by server replies, so a transport failure left it set
  to eat the next unrelated result/error.

## Fix

- `ws-request.js`: `ok:false` rejections are tagged `serverReported` (the global handler
  already toasts those); transport failures are untagged.
- `app.js`: shared `reportSaveError` toasts untagged failures; all 33 sites use it, the four
  boolean chat-panel toggles also revert their checkbox, the audio catch clears
  `audioSaving`, and the schedule form clears its text only on success (and only if the user
  hasn't typed over it since).
- `api.js`: `sendMsg` guards the actual `ws.send` — a CLOSING socket rejecting the frame
  between the readyState check and send now returns false ("not sent") instead of throwing.

## Tests

- `tests/ws-request.test.ts`: serverReported tagging for settle/timeout/socket-close.
- `tests/storage-parse.test.ts`: no silent empty catch remains in app.js; toggle revert,
  audioSaving release, and schedule clear-on-success pins; sendMsg send-guard pin.
- `tests/messages-ui.test.ts`: portalSend pin updated to the reporting form.
