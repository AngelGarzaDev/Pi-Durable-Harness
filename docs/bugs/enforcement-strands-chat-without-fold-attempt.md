# Bug: context enforcement strands a chat with no fold attempts and no escape

- **Status:** fixed (separate stranding bug; agent_a incident cause corrected below)
- **Reported:** 2026-12-24 by agent_a via owner handoff / agent_c investigation (agent_a lead chat lost codemode/delegate/workspace tools mid-chat; only the six billion-context fold tools remained)
- **Severity:** high — a lead chat is silently reduced to conversation/fold tools only, with no self-service escape
- **Area:** billion-context graduated enforcement — `src/extensions/billion-context/nudge.ts` (`evaluateEnforcement`, `enforcementNote`, `filterPayloadTools`)
- **Fixed in:** PR #690 merge b80cc7db2b19dae8e52db7a20cbe302335b48310 (Card 1 stall rescue) + PR #693 merge 46075ad5e0d78df21d6ae586d9e635dcbf98009b pinned 0cb16f7b7150d073ad04096dcf3709ede257855b (Cards 2-4 release/unlock/notice), CI green

## Symptom

Correction (2026-12-24, owner production evidence from agent_a chat 237541): agent_a original incident was NOT caused by context enforcement. The single provider-request line (2026-12-24T06:31:21Z) shows tools=13 including codemode with no later change; acp_status reported no context limit configured for the chat, and enforcement never runs without a limit, so its filter was off; agent_a recovered after being told to make a real codemode call, with no deploy or restart. Likely inferred cause: the model wrongly believed its tools were gone and kept repeating that, in a very full chat that received no fold reminders because its context limit was missing; BC-LIMIT (PR #691) covers the missing limit. The stranding flaw documented here is real but SEPARATE, found by code inspection, and fixed as hardening by PR #690 (Card 1) and PR #693 (Cards 2-4).

A lead chat that worked normally for hours loses codemode, delegate, and all workspace/code tools at once; the model is left with exactly the six billion-context tools (compress, decompress, acp_status, acp_rule, search_context, acp_retrieve). The owner changed nothing and no deploy happened. A subsequent codemode call fails with "Function codemode not available in this chat. No tool calls were made." The restriction persists because the context ratio never falls while restricted.

## Evidence

- Superseded hypothesis, kept for the record: the BC-tools-only shape matches the enforcement payload filter, but the production evidence in Symptom rules enforcement out for agent_a chat 237541; the filter match remains relevant only to the separate stranding flaw. Original evidence bullet: `filterPayloadTools` keeps only `FOLD_TOOLSET` when enforcement state exists (`nudge.ts`, `beforeProviderRequest`). Researcher R3 ruled this in and ruled out reload/eviction/fold/compaction as stored-state causes (see NOTES 2026-12-24 TOOL-LOSS entries); R2 showed no app `configure` path can write a BC-only tool bundle, and R1 showed the top-level codemode error is a per-conversation offered-tools state, consistent with the payload filter.
- Enforcement triggers at anchored ratio >= 0.95 (`ENFORCE_AT`) and clears only at <= 0.85 (`ENFORCE_TARGET_AT`) on an anchored estimate, an at-target estimate after a compress attempt, or opt-out.
- Lead-verified flaw in `evaluateEnforcement` (`nudge.ts`): the harness-compaction fallback fires only at `attempts >= ENFORCE_GRACE_ATTEMPTS` (3) and the stopped state only at `attempts >= 6`, where attempts are compress toolCalls counted since the trigger (`countFoldAttempts`). With zero fold attempts, fallback is never requested, the ratio never drops (no non-fold tools, no growth relief), and the chat stays restricted indefinitely. Clearing also requires the anchor/attempt conditions, so even a post-compaction at-target estimate can fail to clear while unanchored with zero attempts.
- Discriminators still worth checking against production logs for the original chat: `bc-enforce ... event=triggered` lines confirm enforcement; BC-only persisting across a restart would instead indicate stored-state corruption (enforcement state is in-memory and resets on restart).

## Cause

The enforcement state machine made compress attempts the only progress signal. Zero attempts therefore meant zero progress: no fallback compaction, no stopped-state escalation, and no clear — a permanent restriction until restart, manual intervention, or a fold the stranded model does not attempt.

## Verification plan

Fix under PLAN TOOL-LOSS Card 1: count restricted requests in `EnforceState`; request fallback once at 6 restricted requests regardless of below-grace attempts (0/1/2 all strand identically — attempts are monotonic); enter stopped at 12 restricted requests after fallback; clear at target when fallback was requested despite anchor lag. Pinned by new tests in `tests/bc-enforce.test.ts` (zero-attempt rescue/stopped, clear-after-fallback, legacy state without the counter tolerated as 0) plus the existing hysteresis/grace/stopped pins.

## Related work

PLAN.md item `TOOL-LOSS` (agent_c, branch `agent/c-tool-loss`), Card 1; follow-up Cards 2-4 (agent_c, branch `agent/c-tool-loss-followup`, TOOL-LOSS-2) — Cards 2-4 MERGED PR #693 (merge 46075ad5e0d78df21d6ae586d9e635dcbf98009b, pinned 0cb16f7b7150d073ad04096dcf3709ede257855b); docs closeout on agent/c-tool-loss-followup-closeout.

## Follow-up 2026-12-24 (owner: do not close TOOL-LOSS yet)

Card 1's stall rescue merged (PR #690) but cannot explain agent_a still locked at a 68% header. Open hypotheses, in PLAN TOOL-LOSS Cards 2-4: (1) the hooks' contextLimits map stale-smaller than the header's live settingsFor limit (map set only in applySettings' non-child path after the model check; the live-limit resolver is BC-LIMIT, agent_b — production bc-enforce/bc-nudge limit= lines could not be pulled from the lead sandbox or ssh_htpc, so that comparison is still owed against prod logs); (2) same limit but unanchored estimates + zero attempts blocked the at-target clear. Follow-up guardrails on agent/c-tool-loss-followup: widened clear (stopped/limitChanged), a stopped-state release after failed/too-small compaction with a suppression latch, a manual owner enforcement.unlock, and a visible locked notice in the chat UI. Update 2026-12-24 (agent_c closeout of PR #693): BC-LIMIT merged (PR #691 merge 4c13a5b97eba2d65dfcb2a7c8be0dde3f3ec3eae pinned 7d408ec + closeout PR #692 merge e598a39), and follow-up Cards 2-4 merged as PR #693 (merge 46075ad5e0d78df21d6ae586d9e635dcbf98009b, pinned 0cb16f7b7150d073ad04096dcf3709ede257855b, CI green; TOOL-LOSS-2 claim released 4ff73fdc9cd79ff9fb6b4674d3a996760ab57e1a). Card 1 stall rescue merged earlier as PR #690 (merge b80cc7db2b19dae8e52db7a20cbe302335b48310). Resolution (2026-12-24 correction): the owed prod-log limit= comparison is DROPPED — the owner supplied the production evidence directly and it rules enforcement out for agent_a chat 237541 (tools=13 incl codemode, no limit configured, recovery on a prompted real call). Status is fixed for the separate stranding flaw via PR #690 + PR #693. Nothing deployed by merging; production untouched. Separate unbuilt proposal: log the post-enforcement-filter tool list on provider-request (currently logged pre-filter), filed in PLAN.md.
