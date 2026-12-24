# Bug: context enforcement strands a chat with no fold attempts and no escape

- **Status:** open
- **Reported:** 2026-12-24 by agent_a via owner handoff / agent_c investigation (agent_a lead chat lost codemode/delegate/workspace tools mid-chat; only the six billion-context fold tools remained)
- **Severity:** high — a lead chat is silently reduced to conversation/fold tools only, with no self-service escape
- **Area:** billion-context graduated enforcement — `src/extensions/billion-context/nudge.ts` (`evaluateEnforcement`, `enforcementNote`, `filterPayloadTools`)
- **Fixed in:** —

## Symptom

A lead chat that worked normally for hours loses codemode, delegate, and all workspace/code tools at once; the model is left with exactly the six billion-context tools (compress, decompress, acp_status, acp_rule, search_context, acp_retrieve). The owner changed nothing and no deploy happened. A subsequent codemode call fails with "Function codemode not available in this chat. No tool calls were made." The restriction persists because the context ratio never falls while restricted.

## Evidence

- The exact symptom (BC-tools-only) matches the enforcement payload filter: `filterPayloadTools` keeps only `FOLD_TOOLSET` when enforcement state exists (`nudge.ts`, `beforeProviderRequest`). Researcher R3 ruled this in and ruled out reload/eviction/fold/compaction as stored-state causes (see NOTES 2026-12-24 TOOL-LOSS entries); R2 showed no app `configure` path can write a BC-only tool bundle, and R1 showed the top-level codemode error is a per-conversation offered-tools state, consistent with the payload filter.
- Enforcement triggers at anchored ratio >= 0.95 (`ENFORCE_AT`) and clears only at <= 0.85 (`ENFORCE_TARGET_AT`) on an anchored estimate, an at-target estimate after a compress attempt, or opt-out.
- Lead-verified flaw in `evaluateEnforcement` (`nudge.ts`): the harness-compaction fallback fires only at `attempts >= ENFORCE_GRACE_ATTEMPTS` (3) and the stopped state only at `attempts >= 6`, where attempts are compress toolCalls counted since the trigger (`countFoldAttempts`). With zero fold attempts, fallback is never requested, the ratio never drops (no non-fold tools, no growth relief), and the chat stays restricted indefinitely. Clearing also requires the anchor/attempt conditions, so even a post-compaction at-target estimate can fail to clear while unanchored with zero attempts.
- Discriminators still worth checking against production logs for the original chat: `bc-enforce ... event=triggered` lines confirm enforcement; BC-only persisting across a restart would instead indicate stored-state corruption (enforcement state is in-memory and resets on restart).

## Cause

The enforcement state machine made compress attempts the only progress signal. Zero attempts therefore meant zero progress: no fallback compaction, no stopped-state escalation, and no clear — a permanent restriction until restart, manual intervention, or a fold the stranded model does not attempt.

## Verification plan

Fix under PLAN TOOL-LOSS Card 1: count restricted requests in `EnforceState`; request fallback once at 6 restricted requests regardless of below-grace attempts (0/1/2 all strand identically — attempts are monotonic); enter stopped at 12 restricted requests after fallback; clear at target when fallback was requested despite anchor lag. Pinned by new tests in `tests/bc-enforce.test.ts` (zero-attempt rescue/stopped, clear-after-fallback, legacy state without the counter tolerated as 0) plus the existing hysteresis/grace/stopped pins.

## Related work

PLAN.md item `TOOL-LOSS` (agent_c, branch `agent/c-tool-loss`), Card 1; follow-up Cards 2-4 (agent_c, branch `agent/c-tool-loss-followup`, TOOL-LOSS-2).

## Follow-up 2026-12-24 (owner: do not close TOOL-LOSS yet)

Card 1's stall rescue merged (PR #690) but cannot explain agent_a still locked at a 68% header. Open hypotheses, in PLAN TOOL-LOSS Cards 2-4: (1) the hooks' contextLimits map stale-smaller than the header's live settingsFor limit (map set only in applySettings' non-child path after the model check; the live-limit resolver is BC-LIMIT, agent_b — production bc-enforce/bc-nudge limit= lines could not be pulled from the lead sandbox or ssh_htpc, so that comparison is still owed against prod logs); (2) same limit but unanchored estimates + zero attempts blocked the at-target clear. Follow-up guardrails on agent/c-tool-loss-followup: widened clear (stopped/limitChanged), a stopped-state release after failed/too-small compaction with a suppression latch, a manual owner enforcement.unlock, and a visible locked notice in the chat UI. Status stays open until BC-LIMIT merges and the prod log comparison is done; then flip Status/Fixed-in with a Resolution section.
