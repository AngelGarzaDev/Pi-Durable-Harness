# Bug: File-worker calls have no timeout and no reply-size cap; one read can wedge the shared runner

- **Status:** fixed
- **Reported:** 2026-12-17 by agent_a (whole-codebase bug hunt BH3)
- **Severity:** medium — one FIFO/huge-file read hangs a folder's file ops indefinitely and can balloon runner memory
- **Area:** in-sandbox file worker (`runner/file-worker.ts`, `runner/file-worker-client.ts`)

## Symptom

File-worker dispatch passes `BACKGROUND_CONTEXT` (no abort signal, no deadline) to `env.readTextFile`, whose underlying read is uncapped. The worker processes requests sequentially over one NDJSON line protocol: reading a FIFO blocks the worker forever (every later file op for that folder queues behind it with no timeout), and reading a multi-GB file makes both worker and runner buffer the whole reply line in memory unboundedly (`buffer += chunk` with no cap).

## Evidence

- `runner/file-worker.ts:27,96`: dispatch uses `BACKGROUND_CONTEXT`; `readTextFile` result is encoded whole into one reply line.
- `runner/file-worker-client.ts:114`: reply buffer grows without limit; `callFileWorker` (`:159-175`) promises settle only on reply or process exit — no deadline.
- Mitigating: the 120s idle timer kills an idle worker, but each queued call `touch`es it, resetting the timer while wedged.
- No timeout/cap coverage in `tests/file-worker.test.ts`.

## Cause / open suspects

The client/worker protocol has no liveness bound: neither a per-call deadline (with worker restart) nor a maximum reply-line size.

## Verification plan

Sandbox test (skips without bwrap like siblings): create a FIFO in the temp workspace, set a short call timeout, assert the read rejects with a timeout error and a subsequent normal op succeeds against a fresh worker. Fix: per-call timeout that kills+restarts the wedged worker and rejects its pending calls, plus a reply-buffer cap with the same kill-and-reject path. Generous defaults (minutes / 128MiB) so legitimate large uploads/reads are untouched.

## Resolution

Fixed in `runner/file-worker-client.ts`: every call now arms a per-call timer (default 300s, env `PDW_FILE_WORKER_TIMEOUT_MS`, invalid/<=0 falls back to default). On timeout the worker instance is failed: all pending calls reject with a `worker_timeout` coded error, the child is SIGKILLed, and the next call spawns a fresh worker — so a FIFO read wedges only itself. The stdout reply buffer is capped (default 128MiB, env `PDW_FILE_WORKER_MAX_REPLY_BYTES`); exceeding it likewise kills the worker and rejects pending calls with `reply_too_large`. Pending timers are cleared on resolve, child error/exit, and idle-kill paths. Tests in `tests/file-worker.test.ts`: env/default pure test, plus sandbox tests (skip without bwrap) covering a FIFO read timing out then a normal read succeeding on the fresh worker, and an oversized reply being rejected then a small read succeeding.
