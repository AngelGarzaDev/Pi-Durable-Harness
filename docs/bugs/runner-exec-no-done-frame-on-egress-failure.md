# Bug: Runner exec returns no `done` frame when egress relay startup fails (headers already sent)

- **Status: fixed
- **Reported:** 2026-12-17 by agent_a (whole-codebase bug hunt BH3 suspect S3, confirmed by lead read incl. app side)
- **Severity:** low — bash call fails with a misleading "runner closed the connection" instead of the real egress error
- **Area:** `runner/server.ts` (`handleExec`/`runSandboxed`), app exec client (`src/lib/remote-env.ts`)

## Symptom

`handleExec` sends `200` headers before running the command. Inside `runSandboxed`, an internet-scoped command awaits `egressSetup()`; if starting the egress relay rejects, the exception escapes with headers sent, so the response ends with no NDJSON `done` frame. The app's exec client then reports a generic "runner closed the connection before the command finished" — the actual cause (relay failed to start) is lost, and the model/user chase the wrong problem. (No hang: the app client does terminate on stream end.)

## Evidence

- `runner/server.ts:450` `res.writeHead(200, ...)` precedes `:467` `await runSandboxed(...)`; egress setup awaited at `:418`.
- Top-level `handleError` (`:575-590`) can only `res.end()` once headers are sent — no `done` frame is possible there.
- App side `src/lib/remote-env.ts:111-135`: NDJSON loop; stream end without `done` returns `ExecutionError("unknown", "runner closed the connection before the command finished")`.
- `egressSetup` (`:395-404`) already clears a rejected start so the next exec retries (BUG-12 pattern) — only the error reporting is lossy.

## Cause / open suspects

Errors after the 200 head have no channel back to the client except a `done` frame, and `handleExec` never sends one for a `runSandboxed` throw.

## Verification plan

Runner test/fixture: force egress relay start failure for an internet-scoped exec and assert a terminal `done` frame with `ok:false` and an egress-start message (app client then surfaces that message). Fix: try/catch around the `runSandboxed` await in `handleExec`, emitting the `done` frame.

## Resolution

Fixed: handleExec now wraps runSandboxed in try/catch; any throw (e.g. egressSetup rejection) emits an NDJSON done frame {t:"done",result:{ok:false,error:...}} with the error encoded as an exec error (ExecutionError codes preserved via encodeError, others mapped to spawn_error) and logs the cause, instead of ending the stream with no frame. Headers are already sent (200) at that point, so the failure rides the done frame and the app surfaces the real message. Tests: tests/runner-exec-done-frame.test.ts (source pins; server.ts listens on import).
