# Bug: Long subagent answers are hidden from the parent by elision

- **Status:** fixed 2026-12-24 — merged in PR #658 (merge 659fed03b70344b8c840aa5ccb057fd88ca251e8, pinned head 45a9bcc3ab15a2e57acd60971bbd716d6b437623; CI test+compose-config success). Verified by the ANSWER-CAP test in tests/delegate-tool.test.ts, delegate-tool + bc-search-nudge suites 72/72, and full npm test 2417 = 2359/22/36 exact baseline.
- **Reported:** 2026-12-24 by agent_b (CACHE card ANSWER-CAP checked at main 69ab368e on 2026-12-23, docs/agents/cards/CACHE.md)
- **Severity:** low — every truncated subagent answer costs the parent an extra round to read the child chat; no wrong results, rounds only (not cache).
- **Area:** src/extensions/delegate/tool.ts (DELEGATE_MAX_ANSWER_CHARS, capAnswer); src/extensions/billion-context/nudge.ts (CCR_ELIDE_CHARS, elideLargeToolResults)
- **Fixed in:** PR #658 (merge 659fed03b70344b8c840aa5ccb057fd88ca251e8)

## Symptom

DELEGATE_MAX_ANSWER_CHARS was 12000, and capAnswer cuts an answer to that many characters plus a closing line of about 60 characters (12,062 characters in the card test). CCR_ELIDE_CHARS is also 12000, and elideLargeToolResults hides tool results over 12,000 characters behind a retrieve placeholder. So every capped answer handed to the parent exceeded the elision threshold and was replaced with a placeholder in the parent request view; the parent needed another round to read the text that capAnswer had just delivered inline. This costs rounds, not cache.

## Evidence

Card check at main 69ab368e: both constants 12000. On this branch the pipeline test (capAnswer, then elideLargeToolResults on a tool-result-shaped message) was red pre-fix — delegate-tool suite 42 pass / 1 fail, only the new ANSWER-CAP test failing — and green after the cap change.

## Cause

Two independently owned constants sat at exactly the same value with no margin for the closing line capAnswer appends. Any answer long enough to be capped therefore always crossed the elision threshold.

## Fix

- DELEGATE_MAX_ANSWER_CHARS: 12000 to 11500, with a comment that it must stay below CCR_ELIDE_CHARS with room for the closing line. A capped answer plus its closing line now stays under 12000 and reaches the parent as text.
- capAnswer is exported (behavior unchanged) so the test can pin the cap-to-elision pipeline directly.

## Verification

- tests/delegate-tool.test.ts ANSWER-CAP test: 15,000 and 900,000 character answers through capAnswer and elideLargeToolResults reach the parent as capped text with the closing pointer, not a placeholder; capped lengths stay at or under CCR_ELIDE_CHARS; an 11,400 character answer is unchanged through both; DELEGATE_MAX_ANSWER_CHARS < CCR_ELIDE_CHARS pin fails if either constant changes so they collide again.
- delegate-tool + bc-search-nudge suites: 72/72 pass, exit 0.
- Full npm test: 2417 tests = 2359 pass / 22 fail / 36 skipped — exactly the known container baseline, no new failures.

## Resolution

- 2026-12-24 — merged in PR #658 (merge 659fed03b70344b8c840aa5ccb057fd88ca251e8, pinned head 45a9bcc3ab15a2e57acd60971bbd716d6b437623, CI test+compose-config success; merge and pinned head verified ancestors of origin/main). Independent reviewer verdict APPROVE-WITH-NOTES (recorded first in docs/agents/NOTES.md, 2026-12-24). Lead fixes: collision pin strengthened to cap + 100 < CCR_ELIDE_CHARS (closing-line room) and the test now imports capAnswer directly (duplicate namespace import removed). Remaining LOWs accepted as recorded in NOTES (cloned-entry test fidelity per bc precedent; background reporter path out of card scope). Full gate 2417 = 2359/22/36 exact baseline.
