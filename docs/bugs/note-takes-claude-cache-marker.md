# Bug: Billion-context notes take the Claude cache marker and defeat the cache

- **Status:** fixed 2026-12-24 on branch agent/b-note-marker — verified by tests/cache-marker.test.ts (10 new tests) plus cache-marker + bc-* suites 144/144; full gate and PR recorded at closeout
- **Reported:** 2026-12-24 by agent_b (CACHE card NOTE-MARKER checked at main 69ab368e on 2026-12-23, docs/agents/cards/CACHE.md)
- **Severity:** medium — on Claude models the conversation is never read from cache while a fold, rule or nudge note is active (high cost impact, no correctness impact); Muse and OpenAI requests are unaffected.
- **Area:** src/extensions/billion-context/nudge.ts (billionContextHooks.beforeRequest note injection); new src/extensions/billion-context/cache-marker.ts (moveCacheMarkerOffNotes); pi-ai cache_control placement
- **Fixed in:** branch agent/b-note-marker

## Symptom

billionContextHooks.beforeRequest adds a request-only [billion-context] user message at the end whenever a fold, a saved rule or a compress nudge is active ([delegate-budget] notes have the same shape). pi-ai puts the Claude cache_control marker on the last block of the last user or system message, which is then the note. Claude saves its cache only at that marker, and the note is not there on the next request, so the conversation is never read from cache. Replay of 45 rounds: hit rate 32.8% after one fold and 19.7% with one rule, against 96.0% with neither.

## Evidence

Card replay numbers at main 69ab368e (above). On this branch, tests/cache-marker.test.ts pins the helper behavior: pre-fix the module did not exist; post-fix the marker moves to the last block before the note(s) with the marker count preserved across the note-last, empty-trailing-system, two-notes and plain-string cases, and bodies without a marker are returned untouched.

## Cause

The note is the last user message in the provider body, so pi-ai stamps cache_control on its block. The note is request-only (never stored), so the cached prefix ending at the note can never match the next request.

## Fix

- New src/extensions/billion-context/cache-marker.ts moveCacheMarkerOffNotes (card verbatim helper): finds the last message carrying a cache_control block; only when that message is a [billion-context]/[delegate-budget] note does it move the marker to the last block of the preceding non-note, non-empty message (markable block types only) and strip it from the note. Otherwise it returns undefined and the body is left alone.
- nudge.ts: a beforeProviderRequest hook beside beforeRequest returns { payload: next } only when the helper rewrites the body. The file header comment, which claimed the trailing note was cache-safe as-is, is corrected.
- Claude only by construction: non-Anthropic provider bodies carry no cache_control, so the helper returns undefined and Muse/OpenAI requests are unchanged. The note text and when it is sent are unchanged.

## Verification

- tests/cache-marker.test.ts (10 new tests): marker moves off a trailing billion-context note (count preserved, input unmutated, other payload fields kept); empty trailing system message; two notes including delegate-budget; plain-string preceding message; no-marker and malformed payloads untouched; marker on a real last message untouched; a real message merely mentioning [billion-context] is not a note; only-notes-before untouched; non-markable last block untouched; wiring pin on nudge.ts.
- cache-marker + bc-* suites: 144/144 pass, exit 0.
- Full npm test vs the 22 known container fails: run before merge, counts recorded in Resolution at closeout. Owner check after redeploy, only when next using Claude: in a chat with one saved rule, CACHE-LOG cacheRead should grow each round instead of staying flat.

## Resolution

- 2026-12-24 — fixed on branch agent/b-note-marker. Independent reviewer verdict and full-gate counts are recorded in docs/agents/NOTES.md; this section gains the merged PR number at closeout.
