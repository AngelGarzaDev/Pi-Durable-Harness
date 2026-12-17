# Bug: the model never uses decompress (billion-context port)

- **Status:** fixed — live-verified 2026-12-05: decompress called on 2 of 2 runs after the fix (see Result below and `docs/agents/NOTES.md`)
- **Reported:** 2026-12-05 by the user (m00828: "I don't think i've ever seen this harness use decompress.")
- **Severity:** not recorded in the original report
- **Area:** billion-context fold text and per-request nudge (`src/billion-context/folds.ts`, `src/billion-context/nudge.ts` — paths as cited in Cause below)
- **Fixed in:** branch `agent/bug-decompress-report` (fold text hint + per-request fold list)

## Symptom
In normal use the model does not call `decompress` to bring back folded messages. It has no way to know a fold happened or which refs to restore.

## Cause (extension design gap, not configuration)
- Refs (`m00001…`) are never shown to the model. Nothing in `src/billion-context/` writes them into the prompt; they appear only in tool results (compress, search_context, acp_status).
- A fold replaces the covered messages with the summary text alone: `src/billion-context/folds.ts:42-44` builds `summaryMessage` from `summary` only, with no range and no restore hint.
- The per-request nudge only asks the model to compress: `src/billion-context/nudge.ts:19-21`. It never names decompress or refs.
- The browser test (fold + unfold, 2026-12-05) passed only because the refs and the decompress call were written into the test prompts.
- Kernel tool guidance in `/tmp/bc/kernel/src/packs.ts:340-343` is empty for these tools; how the original teaches the model is not yet confirmed (see `unit-projection.ts`, `search/SEARCH.md`).

## Proposed fix (not built)
1. Add the covered range and a restore hint to the fold summary message (`folds.ts`), e.g. "Folded m00001–m00004. Restore with decompress(ref: m00001)."
2. List active folds with their refs in the per-request nudge (`nudge.ts`), ephemeral and at the end of the prompt, so the cached prefix is unchanged.
3. Later and more invasive: ref labels on messages.

## Verification plan
- Unit test: the fold summary contains its range and the restore hint.
- Live check (claude-haiku-5-5, limit 100000, a few cents): no refs in the prompt; ask the model to recall an earlier folded answer; check it calls decompress.

## Result (2026-12-05)
- Fix 1 (hint in fold text) alone: no decompress in 2 live runs. Fix 2 (per-request list of active folds, nudge.ts activeFolds): decompress called in 2 of 2 runs.
- Remaining: answers sometimes say the restored text is not visible in that same turn; search_context also returns folded originals.
