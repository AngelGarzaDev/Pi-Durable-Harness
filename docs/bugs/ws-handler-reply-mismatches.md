# Bug: WS handlers sent replies that contradicted what they had done (failure-then-success, submit-after-failure, mutate-before-persist)

- **Status:** fixed
- **Fixed in:** agent/a-bug-hunt-2026-12-17 (commit 7b3d93c; src/ws/handlers-chat.ts, handlers-secrets.ts, handlers-settings.ts, handlers-schedules.ts, handlers-system.ts; tests/ws-handler-replies.test.ts)
- **Residuals closed:** 2026-12-18, agent/a-ws-residuals, merged PR #491 (merge bee4a08, pinned head 892066f, CI test+compose-config success). Residuals still open by decision are listed under Residual risks below.
- **Reported:** 2026-12-17 by agent_a (whole-codebase bug hunt BH1-narrow2; fixes written by subagent, lead-verified)
- **Severity:** medium — users told an operation failed when it succeeded (retries duplicate/conflict), or told success while memory/disk diverged (deleted schedules resurrect, run-now runs twice)
- **Area:** WebSocket handlers (`src/ws/handlers-*.ts`)

## Symptom

Several handlers sent more than one stamped reply, or replied before/after applying effects in the wrong order. The client settles a `wsRequester` on the FIRST stamped reply for a requestId, so:

1. `chat.submit` reported an AGENTS.md refresh failure, then submitted the message anyway — an error toast for a delivered message; a retry duplicates it.
2. Portal host add/remove sent a failure reply for the "live portal did not register it" warning, then the success payload — the host WAS saved but the UI reported failure, and a retry collides with the saved host.
3. Settings/instructions/schedules mutated in-memory state before persisting: a save failure left memory, disk, and the client's view disagreeing (deleted schedule resurrects on restart; schedule run-now submitted its prompt but never recorded the run, so a retry runs it twice).
4. `portal.test` made a live connection attempt with no re-auth window check, unlike every sibling portal mutation.
5. Secret set: the ok-audit ran inside the try that reports failure — an audit-append failure reported failure for a saved secret, and the catch leaked raw filesystem error messages.
6. `audio.url` redirected the voice servers with no audit entry, unlike every other sensitive change.

## Evidence

- `src/ws/handlers-chat.ts:29-32` (pre-fix): `sendResult(socket, false, ...)` on refresh error, then unconditional submit.
- `src/ws/handlers-secrets.ts:105,111,115` (pre-fix): warning failure reply, then unconditional portal reply send.
- `src/ws/handlers-settings.ts:28-30,49-52`; `src/ws/handlers-schedules.ts:34-35,41-42,50-53,61-63` (pre-fix): apply/mutate before `save*`.
- `src/ws/handlers-secrets.ts:134-141` (pre-fix): no `socket.reauthed()` in `portal.test` (present at `:125` portal.scan, `:96` keygen/host-add).
- `src/ws/handlers-secrets.ts:53-59` (pre-fix): ok-audit in the operation try; catch returned `error.message` verbatim.
- `src/ws/handlers-system.ts:64-80` (pre-fix): voice URL save + client rebuild with no `auditSecret`.

## Resolution

One truthful stamped reply per handler, persist-before-apply:

- chat.submit returns on rules-refresh error without submitting (message not sent; retry is clean).
- Portal host changes answer once with the saved payload; warnings (including a failed live `refreshHosts`) ride the payload's existing `error` status field, which `showPortal` renders in the status line (`public/app.js:3989`). Lead decision: no dedicated `warning` field — reshaping the payload type/client was judged unnecessary risk for a status-line-visible note.
- Settings: persist → `ctx.settings` → apply. Instructions: persist a candidate map, then mutate the aliased live map. Schedules: persist the candidate list for add/delete; toggle mutates then rolls back on save failure; run-now persists `lastRunAt` BEFORE submitting (durable intent, rolled back if that save fails), submits, persists the outcome after, and still replies success (logging loudly) if the post-submit save fails — the run happened.
- `portal.test` is reauth-gated like its siblings (lead corrected the copied refusal wording to "test a host connection").
- Secret auditing is best-effort (`auditSecretBestEffort`, own catch, logs only) for ok/refused/not-re-authed paths; `checkSecret` validation messages stay verbatim; unexpected store errors get the generic `publicError` ref (`src/ws/errors.ts`), never a raw filesystem path.
- `audio.url` writes an audit entry `{action:"set", name:"audio-url", outcome:"ok"}` after applying, mirroring auth.set/clear (lead accepted the `audio-url` audit name; non-secret audit names have precedent, e.g. "push").

Tests: new `tests/ws-handler-replies.test.ts` (24 tests; 19/24 failed pre-fix, 24/24 pass post-fix) plus existing neighbor suites (ws-router, secrets-ws, portal-ws, audio-url-ws, schedule-server, protocol, etc.) green.

## Residual risks / open questions (documented, not fixed here)

- `applyToAll` failing midway after a successful settings persist still yields a router failure reply though settings are saved (idempotent retry makes this benign).
- ~~`auditPortal` throwing after a portal save still reaches the catch failure reply~~ — RESOLVED pre-existing (dabf8a8): all three sites already wrap the audit in a log-only inner catch (verified 2026-12-18, agent/a-ws-residuals); throwing-audit pins now cover keygen and host-remove as well as host-add (tests/ws-handler-replies.test.ts). auth.set/clear audits remain unguarded sibling-style (unchanged).
- ~~`push.allow-set` success path sends no stamped direct reply~~ — FIXED 2026-12-18 (agent/a-ws-residuals): success now sends `sendResult(socket, true, {kind:"push"})` after the broadcast (mirrors push.decide), and all audits in `src/ws/handlers-interactions.ts` (push.decide + push.allow-set, refused and ok) became best-effort log-only via auditPushBestEffort. Pins: tests/ws-router.test.ts (stamped success), tests/ws-handler-replies.test.ts (throwing audit after save for push.allow-set, push.decide ok and refused).
- `handleWorkspaceConfig` (workspace.set-config, `src/ws/handlers-folders.ts`) audited raw — FIXED 2026-12-18 (agent/a-ws-residuals, reviewer MEDIUM): all four audits in the file (workspace.set-config refused + ok, folder.delete refused + ok) are best-effort log-only via the local auditFolderBestEffort, same precedent as handlers-secrets/handlers-interactions. The ok-path audit ran after `saveWorkspaceConfigs` and before the broadcast, so a throwing audit flipped a saved setting into a router failure and skipped the broadcast. Pins: tests/ws-handler-replies.test.ts (workspace.set-config ok + refused with a throwing audit).
- Remaining post-save throw points in the push paths (pre-existing, documented not fixed here): in `handlePushAllowSet` the legacy `saveAllowances` cleanup and `broadcastPushAllow` still run after `setFolderPushAllow` has saved, so a throw there becomes a router failure reply despite the save (and the stamped success is then never sent). Same shape in `handlePushDecide`/`handleWorkspaceConfig`: `broadcastPushAllow` throwing after the save/audit still fails the reply. Fixing these means deciding how much of a handler may fail after its effect landed; left as a residual rather than widened silently.
- Best-effort audit loss is client-silent by design: a failed audit append is `console.error`-only (the auditSecretBestEffort precedent in handlers-secrets.ts). The operation's reply never reports an audit failure; the log line is the only trace. Accepted tradeoff, stated here so it is a decision, not an accident.
- `view-fanout.ts` `deliver` ignored the registry's `subscribers` argument — VERIFIED BENIGN + TIDIED 2026-12-18: a pending joiner has no baseline, so the mismatch fallback always sent it the full view (never an inapplicable patch; a hypothetical raw patch self-heals via resync). deliver now honors `subscribers ?? socketsFor(chatId)`; pins in tests/view-patch-wiring.test.ts (pending-join full view; explicit subscribers exclude socketsFor-only sockets).
- `schedule.add` accepts any harness-resolvable chatId including hidden/task-owned chats — probably fine single-user.
- ~~`voice.tts` has no text-length cap beyond the 16MB frame at the handler~~ — VERIFIED BENIGN 2026-12-18: VoiceClient.speak (src/integrations/voice.ts) rejects trimmed text over MAX_SPEECH_CHARS=4000 BEFORE any provider call, surfaced verbatim by the handler. No handler-level mirror (would flip not-configured vs too-long precedence for no gain). Handler pin with a real VoiceClient in tests/ws-router.test.ts (4001 refused pre-fetch, 4000 spoken).
