# Bug: a mid-task tool-restricted turn (tool_choice=none) presents to the user as an agent stop

- **Status:** open — documented 2026-12-22 at the user's request ("Document the fact that you stopped. We need to look into that as a potential bug or improvement."). Root cause not located; no fix attempted yet. Needs investigation in the harness/request layer, not the chat UI.
- **Reported:** 2026-12-22 by the user in the agent_b session, while agent_b was mid-task on `agent/b-subagent-collapse` (off `caf8de5`, PR #575 closeout). The user asked why the agent had stopped.
- **Severity:** moderate — stalls unattended/autonomous runs silently and costs a user nudge to resume; the in-conversation task state is also the only resume record, so a confused stop risks losing the thread of work.
- **Area:** per-message provider request shaping (tool_choice / tool availability) and turn-loop continuation in the harness. No application `src/` defect is proven; where the restriction is set is the first investigation step.

## Summary

Mid-task, one assistant turn produced only a short text status ("Investigating where subagent replies currently spill beyond one line — checking the summary helper and how delegate results are grouped, then I'll collapse them to a single line by default.", chat ref `m01100`) with **no tool calls**, and the turn simply ended. No `DONE` marker was emitted — correctly, per the output contract, since the task was incomplete — but with no tools and no `DONE`, the turn is indistinguishable from the agent stopping or crashing.

When the user asked why it had stopped, the model reported (from system-side information visible to it) that tools had been disallowed for that message — i.e. the harness sent that request with a tool restriction such as `tool_choice=none` — forcing a text-only reply. The restriction itself may have a legitimate trigger (a guard, a retry state, a provider round-trip constraint); what is missing is (a) any visible signal to the user that a restriction was applied and the run expects to continue, and (b) automatic continuation to the next tool-using turn without a user nudge.

This report does **not** claim a proven cause. The exact request that carried the restriction was not logged with its reason, so today nobody can say which component set it or why. That invisibility is part of the bug.

## Timeline (2026-12-22, agent_b session, branch `agent/b-subagent-collapse`)

1. **Task under way.** agent_b was investigating "Subagent responses should also be collapsed to a single line by default": read `public/views/delegate-view.js`, `toolSummary` in `public/views/tool-view.js`, `items()`/`renderToolRow()`/`renderRun()` in `public/app.js`, `public/views/run-view.js`, and related CSS. Branch clean at `caf8de5`.
2. **Text-only status turn (~`m01100`).** The next assistant message was the one-line status quoted above, with no tool calls, ending the turn. The investigation did not continue in that turn.
3. **User noticed a stop.** "why did you stop" (paraphrased in the session record).
4. **Explanation.** The assistant replied that it had not stopped intentionally: the harness had forced a text-only message (tools disallowed for that turn), and omitting `DONE` was correct because the task was incomplete — which is precisely what made the turn look like a stop.
5. **User direction.** "Document the fact that you stopped. We need to look into that as a potential bug or improvement."
6. **Aggravating loop.** In the turns that followed, repeated `compress` attempts were skipped as no-ops because the offered ranges were entirely within protected (newest) exchanges, burning many turns before a tier-2 consolidation fold (`m00001–m01191`, ~261k tokens saved) finally succeeded. Related to this bug only in that both waste autonomous-run turns; the compress behavior has its own history (`docs/bugs/compression-tool-range-boundary-failures.md`, fixed for range boundaries in PR #181) and its nudge-suggestion logic is a separate follow-up.

## Impact

- **Silent stall:** an unattended run appears finished/stuck; work resumes only when the user notices and nudges.
- **Ambiguous end state:** "no tool calls + no DONE" cannot be distinguished by the user from a crash, a provider failure, or a deliberate stop.
- **Wasted turns:** the resume conversation itself (explanation + documentation + the compress retry loop) consumed a substantial slice of the session before investigation resumed.

## Expected vs actual

- Expected: if the harness restricts tools for one message mid-task, that fact and its reason are logged server-side and surfaced to the user (status line/notice), and the run continues automatically on the next turn — or, if continuation is impossible, the chat is visibly parked in an explicit awaiting-user state.
- Actual: a plain text status message; the turn ends; nothing distinguishes "restricted, will resume" from "stopped".

## Reproduction / investigation start

Not deterministically reproduced; observed once, with the restriction visible only from the model side. To investigate:

1. Find where per-message `tool_choice`/tool restrictions are set on the provider-facing request path (harness request construction; check codemode and any doom-loop/context guards that can force a text-only round).
2. Add a server log line when a request is sent tool-restricted: chat id, restriction kind, and the reason code/component that set it. (Precedent: the `bc-nudge` decision log added for the billion-context nudge, PR #556 — same "make the decision visible" pattern.)
3. Decide the continuation contract: auto-resume after a transient restriction vs explicit awaiting-user state — record the decision in the PLAN card before building.

## Suggested fix directions (no contract change proposed yet)

- Log every tool-restricted request with its reason (invisibility is the core defect).
- Surface a transient notice in the chat when a restriction is applied ("tools unavailable for this message — continuing"), using existing notice/status channels.
- Preserve continuation: after a tool-restricted text-only turn in an active task, the loop should re-prompt/continue without requiring a user message, where the loop design allows; otherwise park visibly.
- Separately: context-fold nudges should not suggest ranges that are entirely protected/no-op (see aggravating loop above).

## Related

- PLAN backlog item: "(found while working) Mid-task tool-restricted turn looks like a stop" (this incident).
- `docs/bugs/compression-tool-range-boundary-failures.md` — earlier compress retry loop (fixed PR #181).
- `docs/bugs/raw-tool-call-text-devolution.md` — guard PR #554 prevents a different way a text-only turn can derail a run; unrelated mechanism, same lesson (text-only turns need explicit handling).
