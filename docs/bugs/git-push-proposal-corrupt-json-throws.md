# Bug: Corrupt push proposal makes github_push approval throw; proposal write is non-atomic

- **Status:** fixed
- **Fixed in:** agent/a-bug-hunt-2026-12-17
- **Reported:** 2026-12-17 by agent_a (whole-codebase bug hunt BH2)
- **Severity:** low — an approve click throws out of the tool instead of failing cleanly, and the orphaned proposal is never discarded
- **Area:** approval-gated push (`src/git/git-push.ts`), `GitPushService.pushInner` / `proposeInner`

## Symptom

Proposal JSON is written with a plain non-atomic `writeFileSync`, so a crash mid-write can leave a truncated proposal file. When the person later approves, `pushInner` parses that file *before* entering its try/finally: the `SyntaxError` escapes `service.push` (the tool throws instead of reporting "The push failed: …"), and the finally-block discard never runs, so the corrupt proposal file is orphaned forever.

## Evidence

- `src/git/git-push.ts:141`: plain `writeFileSync` for the proposal JSON — elsewhere the repo writes JSON stores via `writeJsonAtomic` (`src/lib/json-file.ts`).
- `src/git/git-push.ts:161`: `JSON.parse` sits before the `try` at `:163`; the discard cleanup is in that try's `finally` (`:175-178`).
- The serial queue itself survives the throw (`:47`), so later pushes still work.
- No corrupt-proposal test in `tests/git-push.test.ts`.

## Cause / open suspects

Parse placed outside the guarded region, and the write not using the atomic helper, combine into throw-plus-orphan on a truncated proposal.

## Verification plan

Test: a truncated proposal file yields `{ ok: false, error: … }` from `push` (not a throw) and the proposal file is discarded. Fix: parse inside the try (discard in finally), write proposals with `writeJsonAtomic`.

## Resolution

Fixed on `agent/a-bug-hunt-2026-12-17`: `JSON.parse` moved inside the try in `pushInner` (SyntaxError -> "This push proposal is corrupt; propose the push again.", finally discards the file), and proposal writes switched from `writeFileSync` to `writeJsonAtomic` (`src/lib/json-file.ts`). Test added in `tests/git-push.test.ts`: a corrupt proposal file fails cleanly (no throw) and is discarded. Targeted run: 20/20 pass.
