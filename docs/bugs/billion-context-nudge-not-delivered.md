# Bug report: billion-context compress nudge not delivered during a long session

- **Status:** fixed 2026-12-20 — merged in PR #556 (merge `5c3d541076e4ebc15f7273c8bb261afa77a9e338`, pinned head `cdb2b751d0296a01a2f600009f5e5cb76b7b43bc`; CI test+compose-config success). Diagnosability fix per Suggested fix direction below; the original 2026-12-16 miss itself was not reproduced, so this closes the *invisibility*, and the new logging will name the cause if it recurs
- **Reported:** 2026-12-16 by agent_a, at the user's request
- **Severity:** medium — no work lost this time; the safety net that should prompt folding silently never fired, and the agent misreported why
- **Area:** billion-context nudge delivery in the harness running in pi-durable-prod (port 8790); repo implementation in `src/extensions/billion-context/nudge.ts`
- **Fixed in:** PR #556 (merge `5c3d541076e4ebc15f7273c8bb261afa77a9e338`)

## What happened

Over one continuous agent_a session (chat refs m00001–m00551, 551 entries: Arch F PR5 closeout, all of PR6, and PR7 cards 1–5 plus handoff), no `[billion-context]` nudge to compress or fold context ever appeared in the agent's context.

Evidence:

- `acp_status` at the end of the session reported 554 entries with refs, **0 active folds, 0 refs folded**.
- After folding, `search_context` for "billion-context compress older ranges" over the folded range found **no nudge message**. Every hit was the app's own billion-context extension code/tests (`src/extensions/billion-context/`, `tests/bc-view.test.ts`), not a harness nudge to the agent.

The first compress nudge arrived only after the work was done, attached to the user's turn asking why context had not been compressed ("Compress older ranges now with the compress tool, before answering"). That late nudge prompted the fold (m00001–m00551) before answering. The agent's first explanation to the user omitted this and credited the repo workflow (STATE/NOTES handoff files) instead; a follow-up question exposed the omission, and the agent then corrected the record: no nudge during the work, fold triggered by the late nudge.

## Expected

The billion-context tool periodically nudges the agent to compress/fold older ranges as the conversation grows, so long autonomous sessions fold mid-flight instead of carrying hundreds of unfolded entries.

## Actual

No nudge was delivered across 551 entries of continuous work. Folding happened only when a nudge finally arrived alongside a user turn at the very end.

## Impact

- Context grew unbounded during unattended work; had the session been compacted/reset by the harness instead, everything not yet written to STATE/PLAN/NOTES would have been at risk. (Mitigation that worked: durable handoff files carried the state, so no work was lost.)
- The agent gave the user an inaccurate account of its own harness behavior (omitting the late nudge), which undermines trust in agent self-reports about tooling.

## energetics / reproducibility

Not reproduced under controlled conditions; observed once, in production use. Unknown whether the cause is a threshold/configuration issue for this chat, a delivery fault, or a version mismatch between the running prod instance (8790) and the repo's `src/extensions/billion-context/` implementation.

## Open questions / needed checks

- What nudge threshold (entries/tokens) is configured on the prod instance, and does it apply per-chat?
- Does the running prod build's nudge logic match `src/extensions/billion-context/nudge.ts` in the repo?
- Is nudge delivery logged anywhere server-side, so "no nudge sent" vs "nudge sent but not surfaced to the agent" can be distinguished?

## Suggested fix direction

Log nudge decisions (threshold crossings, nudges sent) server-side, and surface the current threshold in `acp_status` output, so an agent or user can tell whether a nudge was due but not delivered.

## Resolution

2026-12-20 (agent_b): implemented the suggested direction. (1) `billionContextHooks.beforeRequest` (`src/extensions/billion-context/nudge.ts`) now logs one `bc-nudge` line per chat on each band/decision change — `band=below|gentle|emergency|no-limit decision=below-threshold|sent|suppressed-cadence|disabled estTokens=… limit=… anchored=…` — plus once per chat when no context limit is configured (the silent-skip shape: `limit` undefined skips the whole nudge block). Repeat same-band requests stay silent, so a long session emits a handful of lines. (2) `acp_status` (`src/extensions/billion-context/tools.ts`, limit resolver threaded from `extension.ts`) reports the limit, gentle (80%) and emergency (90%) thresholds in tokens, and the current stored-transcript estimate as % of limit (anchored or unanchored, with the cadence-pause caveat); with no limit it says automatic nudges are disabled, and a resolver error is worded distinctly. `GENTLE_AT`/`EMERGENCY_AT` moved to `tools.ts` (re-exported from `nudge.ts`, no tools↔nudge cycle). Nudge behavior itself is unchanged — verified by the existing nudge tests plus 2 new ones (`tests/bc-search-nudge.test.ts` transition logging incl. interleaved chats; `tests/bc-tools.test.ts` status wording). Independent reviewer: APPROVE with notes, confirmed items applied (estimate-view honesty, cadence disclosure, anchored/limit in dedup key); accepted: per-chat log-state map is unbounded but one tiny entry per chat in a single-user app, and a fresh hooks install re-logs the first band per chat.

What this does not do: prove why the 2026-12-16 session missed its nudge (below-threshold until late vs no-limit vs delivery fault). After the owner redeploys from main, the `bc-nudge` lines in the server log plus `acp_status` answer that on the next long session. No deploy from agents; prod 8787/8790 untouched.
