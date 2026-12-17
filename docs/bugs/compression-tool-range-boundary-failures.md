# Bug: manual context compression repeatedly rejects valid-looking ranges; tool-call/result boundary rule is undiscoverable from the error

- **Status:** fixed — merged in PR #181 (merge `e411a6b`, agent_a BC13); acceptance criteria below are met by specific-error-on-first-failure (no auto-adjust) plus documented boundaries. Correction to the report's framing: the cause WAS in this repository's billion-context port — `compressTool` in `src/billion-context/tools.ts` discarded the parser's per-entry `invalidReasons` (parse-invalid attempts, including same-line summaries that `parseLineEntry` rejected despite its own message promising them, died with the bare generic error on every retry), `planFold`'s boundary refusals named no nearest valid ref, and the boundary rule was documented in neither the `compress` description nor `acp_status`. No maximum range length exists in the parser or `planFold` (the ~124-entry pattern was coincidence). Fixed by surfacing dropped-entry reasons on zero-range and partial paths, naming the exact end/start ref in boundary errors, salvaging same-line summaries, and documenting the rule plus first-unfolded/newest-tool-result anchors in `acp_status`
- **Reported:** 2026-12-10 by the user in the agent_c session working on QN6 (agent_c); the user explicitly classified this as a bug and asked for meticulous documentation
- **Severity:** not recorded in the original report
- **Area:** the chat harness's `compress` / `acp_status` tools and the system's automatic context folding. No application source files (`src/`, `public/`) are involved.
- **Fixed in:** PR #181 (merge `e411a6b`, agent_a BC13); regression tests in `tests/bc-parse.test.ts`, `tests/bc-view.test.ts`, `tests/bc-tools.test.ts`, `tests/bc-refs-note.test.ts`; full suite 760/760 at merge

## Summary

During a long QN6 work turn, the agent tried more than fifty times to manually compress the then-unfolded conversation ranges. **Every attempt failed** with the same generic error:

```text
No valid ranges (no-valid-ranges). Use: m00150–m00220 topic, then the summary.
```

This happened even though `acp_status` reported the refs in those ranges as valid, and even though the ranges were well-formed by every criterion the tool documentation and the error message itself suggested (correct header format `mNNNNN–mNNNNN topic`, plain-text block summaries, refs inside the reported valid range).

The actual acceptance rule was only revealed by accident, on an attempt that the tool *partially* processed, when it returned two specific reasons instead of the generic one:

```text
skipped m00748–m00870: range ends at a tool call whose result follows (m00870); include the result
skipped m00871–m00921: range starts at a tool result (m00871); include its tool call
Nothing folded.
```

In other words: **a compressible range must end on a tool-result ref and must start on a tool-call ref** (tool call/result pairs occupy alternating refs). A range ending on a tool call, or starting on a tool result, is silently invalid — and the generic `no-valid-ranges` error never mentions this. After applying that rule, the very next attempt succeeded immediately:

```text
folded m00748–m00871 (124 entries)
folded m00872–m00923 (52 entries)
```

## Impact

- **Wasted context:** every failed attempt is itself part of the conversation and consumes context. During QN6 the context grew from roughly 129k toward roughly 194k of the 200k window (system notices at successive turns reported, in order, figures in the 129k, 132–136k, 160–169k, 172–181k, and 185–194k ranges) — i.e. the retry loop measurably worsened the pressure it was trying to relieve, and came close to exhausting the window mid-task.
- **Task paused:** the user interrupted the QN6 `git_push` approval while asking for compression first ("Can you compress before continueing with the task?"), then instructed "stop the task at hand and document what is happening here with compression". QN6 code (`c4566af`) therefore remains committed locally on `agent/c-qn6-notify-feedback` but unpushed, with no PR, pending a resume step recorded in `docs/STATE.md`.
- **Misleading diagnostics:** `acp_status` reported "Valid refs in this chat: m00001–mNNNNN" including the unfolded segment, and the folded-ref count stayed constant (12 active folds, 743 refs folded) throughout the failures. Nothing in `acp_status` output indicated which sub-ranges were actually foldable, or the call/result parity constraint.
- **Risk if the window had filled:** context is compacted or reset without warning mid-task (per the working instructions); exhausting it during a retry loop risks losing in-conversation state. The durable record of QN6 existed only because commits were made before the compression attempts.

## Timeline (2026-12-10, agent_c session, QN6 turn onward)

All refs below are the chat's `mNNNNN` entry refs. System auto-folds had covered `m00001–m00747` (in 12 folds) when the QN6 user turn began at `m00748`.

1. **QN6 work (m00748–m00871).** Branch `agent/c-qn6-notify-feedback` cut from `origin/main` `6d8b5a3` (PR #178). PLAN claim committed (`3323fa4`). QN6 implemented (denied-permission status, `notification.onerror`, first-load chat titles), targeted tests 30/30, `node --check` OK, code committed as `c4566af425f6281b4e396adb8bde0b96ce145770`. ORIGIN check before commit: `HEAD..origin/main = 0`.
2. **First compression attempts (during QN6, from about m00763 onward).** The agent called `compress` on the unfolded segment with many different end refs. Every call returned `No valid ranges (no-valid-ranges)`. End refs tried in this phase included (as recorded in the session's own summaries): 763, 765, 767, 769, 771, 773, 775, 777, 779, 781, 783, 785, 787, 789, 791, 793, 795, 797, 800, 801, 813, 815, 817, 830, 851, 853, 855, 857, 863, 865, 867, 869, 871, 873, 874–875, 876–877, 880, 884, 886, 888 — plus sub-ranges such as `m00748–m00800` and `m00838–m00839`. All failed identically. No attempt in this phase produced the boundary-specific reasons; the generic error was the only feedback.
3. **`acp_status` checks (interleaved).** Repeatedly reported e.g. "Entries with refs: 883 (newest m00883). Valid refs in this chat: m00001–m00883. Active folds: 12, refs folded: 743." — the folded count never changed during QN6, confirming none of the manual attempts folded anything, while the valid-ref range kept growing. This gave no segment-boundary or parity information.
4. **Push interrupted.** The agent completed `git rev-parse HEAD` / clean-tree checks to prepare the QN6 push; when the `git_push` tool was invoked it was **aborted by the user** ("Tool git_push was aborted"). The user asked: "Can you compress before continueing with the task?"
5. **More attempts in the new turn.** Ranges tried included `m00748–m00878`, `m00748–m00880`, `m00748–m00884`, `m00748–m00886`, `m00748–m00888`, `m00748–m00899`, `m00748–m00905`, `m00748–m00907`, `m00748–m00909`, `m00748–m00911`, `m00748–m00913`, `m00748–m00915`, `m00748–m00917`, `m00748–m00919`, `m00748–m00921`, `m00748–m00923`, and sub-ranges `m00874–m00875`, `m00878–m00917` — including one attempt using an ASCII hyphen header instead of the en-dash shown in the example. **All returned the same generic error.** The user then said: "Ok, we need to stop the task at hand and document what is happening here with compression."
6. **Minimal documentation committed.** `docs/STATE.md` agent_c summary rewritten to record the QN6 pause and `docs/NOTES.md` gained a short entry; committed locally as `c55c999` ("agent_c: record QN6 pause before push and compression boundary rules") on the same branch (ahead 3, unpushed).
7. **User clarification.** Asked which issue to document as a bug, the user chose: "Compression failures — document those attempts/boundary bug meticulously", then: "Let's go back a document this in great meticulous detail. I consider this a bug." This report is that document.
8. **Boundary rule discovered.** A two-block attempt — block 1 `m00748–m00870`, block 2 `m00871–m00921` — was the first to produce specific feedback:

   ```text
   skipped m00748–m00870: range ends at a tool call whose result follows (m00870); include the result
   skipped m00871–m00921: range starts at a tool result (m00871); include its tool call
   Nothing folded.
   ```

   This reveals the parity rule: refs alternate tool-call / tool-result for tool-using turns, references `m00870` (call) and `m00871` (its result) are a pair, and a fold range must not cut a pair in half — it must end after a result and start at the following call.
9. **Successful compression.** Immediately after, with split points adjusted to the rule (`m00748–m00871` ends on the result `m00871`; `m00872–m00923` starts on a tool call and ends on a result):

   ```text
   folded m00748–m00871 (124 entries)
   folded m00872–m00923 (52 entries)
   ```

   Context dropped from ~194k back to a small working size. Decompressing `m00872` afterwards successfully restored that segment, confirming the refs remain addressable.

## Expected vs actual

- **Expected:** given `acp_status` says refs `m00001–mNNNNN` are valid, `compress` should either (a) accept any well-formed range within that span, or (b) — if there are structural constraints such as tool-call/result pairing, finished-usertoremain-turn requirements, or maximum range length — state the violated constraint in the error on the first failure, ideally with the nearest valid boundary.
- **Actual:** more than fifty attempts failed with a single generic message ("No valid ranges… Use: m00150–m00220 topic, then the summary") that restates the header format but none of the real constraints. The one attempt that produced actionable reasons did so only because it happened to use two blocks whose specific defects (end-at-call, start-at-result) the tool chose to name individually while still folding nothing.

## What was ruled out during the session (evidence-based)

- **Header format:** attempts used the documented header shape (`mNNNNN–mNNNNN topic`, en-dash as in the tool's own example, summary text following). One attempt also used an ASCII hyphen. All failed the same way; the successful attempt used the same en-dash header format as the failures, so format was not the differentiator.
- **Ref validity:** `acp_status` repeatedly listed the attempted refs within the valid span; `decompress` later worked on the same refs.
- **Summary content/length:** summaries changed substantially across attempts (different detail levels, single-block and multi-block); none succeeded until the boundary split changed. Content was not the differentiator.
- **"Already folded" confusion:** the folded count (743 refs, folds ending at `m00747`) never changed during the failures, and the successful fold began exactly at `m00748`, confirming the segment was unfolded and foldable once boundaries were right.

## Observations that are *consistent* with, but do not by themselves prove, contributing factors

- **Segment length:** the unfolded QN6 segment was ~170 entries when finally folded; the successful manual ranges were 124 and 52 entries. Earlier system folds were at most ~125 entries (largest observed: `m00230–m00354`, 125 entries). Whether there is a hard maximum near ~125 entries is **not proven** by this episode — the successful 124-entry block is suggestive only. It is recorded here as an observation for whoever fixes/verifies the tool, not as a conclusion.
- **Finished-turn requirement:** attempts made *during* the still-running QN6 user turn, targeting the current segment, also failed — but so did attempts in later turns targeting the same segment with wrong parity boundaries, so "current turn" was not the sole cause. The parity rule alone explains every failure observed, including all of them: each failed range either ended on a tool-call ref or started on a tool-result ref (including ranges ending at the then-newest ref, which was typically a tool call whose result had not yet been assigned a following ref).
- **`acp_status` usefulness:** it reports totals and the valid ref span, but not foldable segment boundaries or call/result parity, so an agent cannot construct a valid range from its output alone.

## Reproduction (for the tool maintainer)

1. In a chat, generate a long series of tool calls in one user turn (so many consecutive refs are tool-call/tool-result pairs).
2. Call `acp_status`; note the valid ref span and that the recent segment is unfolded.
3. Call `compress` with a range that **ends on a tool-call ref** (i.e. include a call but not its result). Observed: `No valid ranges (no-valid-ranges)` with no mention of the boundary problem.
4. Call `compress` with a range that **starts on a tool-result ref** (include a result but not its preceding call). Observed: same generic error (when sent as a single block), or the specific "starts at a tool result; include its tool call" reason (when sent as the second block of a two-block call whose first block was also invalid).
5. Adjust the split so the range ends on a result ref and the next range starts on the following call ref. Observed: immediate success (`folded mNNNNN–mNNNNN (N entries)`).

## Suggested fixes (for the harness/tooling owner — not implemented here)

1. **Specific errors on first failure:** when a range is rejected for ending at a tool call or starting at a tool result, say so immediately (the two messages quoted above are ideal) and, if possible, name the nearest valid end/start ref.
2. **Boundary info in `acp_status`:** report the currently foldable segments (or at least the first valid start ref and the parity/last-tool-result ref), so agents can construct valid ranges without trial and error.
3. **Auto-adjust or accept:** consider accepting ranges that cut a call/result pair by rounding the boundary outward/inward with a notice, instead of rejecting the whole call.
4. **Length guidance:** if a maximum entries-per-range limit exists, document it in the `compress` tool description and in the error; if the ~124/125-entry pattern observed here hints at such a limit, the error should say so.

## Workaround used (until fixed)

- Split ranges only between a tool result and the next tool call: end ref = a result, start ref = the following call.
- Keep blocks at or below ~124 entries (observed-safe size; not a proven limit).
- Stop retrying after a couple of identical generic failures; instead change strategy (different boundary, smaller finished segments, or end the turn so the system auto-folds), because each failed attempt consumes the very context the compression is meant to relieve.
- Keep durable state on disk (commits, `docs/STATE.md`, `docs/NOTES.md`) before attempting compression, so a context reset cannot lose the task state. (In this episode QN6 was safe for exactly this reason.)

## Related records in this repository

- `docs/NOTES.md` (agent_c, 2026-12-10): short version of the boundary rule and the QN6 pause record, commit `c55c999`.
- `docs/STATE.md` (agent_c summary): QN6 paused before push; resume steps (fetch/rebase check, push `agent/c-qn6-notify-feedback`, PR, merge pinned head `c4566af…`, docs tick).
- QN6 code itself: commits `3323fa4` (PLAN claim) and `c4566af425f6281b4e396adb8bde0b96ce145770` (code), local only on `agent/c-qn6-notify-feedback` at time of writing.
- `docs/bugs/qn-background-notifications-open.md`: the separate QN5 application bug that QN6 was addressing when this compression bug interrupted it. QN5 remains open and is the user's host-related investigation; it is not part of this report.

## Acceptance criteria for closing this bug

- Reproduction steps above: a range ending on a tool call or starting on a tool result either succeeds (auto-adjusted, with notice) or fails on the **first** attempt with an error naming the boundary problem and the nearest valid boundary.
- `acp_status` (or the `compress` tool description) documents any maximum range length and the tool-call/result boundary rule, so a valid range can be constructed without trial and error.
- Regression check: in a long tool-heavy turn, an agent can compress the current unfolded segment in at most a couple of attempts using only documented rules, without exceeding a small retry budget.
