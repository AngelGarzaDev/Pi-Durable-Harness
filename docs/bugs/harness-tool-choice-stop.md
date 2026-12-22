# Bug: a mid-task tool-restricted turn (tool_choice=none) presents to the user as an agent stop

- **Status:** open — documented 2026-12-22 at the user's request ("Document the fact that you stopped. We need to look into that as a potential bug or improvement."). Investigated 2026-12-22 (agent_b, see Investigation section below): the reported `tool_choice=none` mechanism is ruled out in this codebase and the installed libraries; the run-ending step is explained (text-only answer + keep-going cap of 1), but why those two answers were text-only is undecidable retrospectively without per-request logging. Logging proposal refined in the PLAN card; not yet built.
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

## Investigation (2026-12-22, agent_b)

Two parallel read-only researchers (repo paths; installed `@earendil-works/pi-durable` + pi-ai under `node_modules`) plus lead verification in code and in this chat's own entry refs. Conclusion up front: **nothing sets `tool_choice=none` — the knob is not even exposed by the installed harness types** — and the run actually ended through the ordinary keep-going cap after a text-only answer. The assistant's contemporaneous explanation (entry `m01135`: "the harness forced one reply with no tool calls") is not supported as stated; early session summaries repeated that claim uncritically, which is how this report's first version framed it.

### Ruled out

- **No `tool_choice` setter exists.** `grep` finds no `tool_choice`/`toolChoice` anywhere in `src/` or `public/`. The installed pi-durable `ConversationStreamOptions` (`node_modules/@earendil-works/pi-durable/dist/core/types.d.ts:582-600`) has no `toolChoice` field. pi-ai does map `options.toolChoice -> params.tool_choice` (`anthropic-messages.js:1116-1122`), but no caller ever sets it. The one per-request payload hook, `beforeProviderRequest`, has zero implementers in `src/`. `settings.stream` is spread untyped and sticky per chat (`agent.js:47`, `generation.js:115`), not a per-message switch. The retry path retries only on error with the same options (`generation.js` classify ~645-649) — no retry-with-restriction logic exists.
- **Codemode narrowing, voice `noTools`, billion-context `beforeRequest`, judge/compaction internal calls, steering** — each inspected and ruled out (the billion-context hook transforms messages only, `src/extensions/billion-context/nudge.ts:394`; it never touches provider request params).
- **Message-threads wire omission is innocent by design**: Anthropic threads are on by default (`src/agent/message-threads.ts`, `PI_MESSAGE_THREADS=off` rollback); a thread-continue request omits `tools` on the wire because the server keeps the conversation/system/tools (`anthropic-messages.js:241-262`), and pi-ai falls back to a full thread on prefix/system/tools change or a gone server thread. The model retains its tools in that mode.

### What the entry refs show

- `m01100` — assistant text-only status ("Investigating where subagent replies currently spill beyond one line…"), no tool call. Run pauses.
- `m01101` — `[Keep going] If the task is complete… If it is not complete yet, continue the work.` The keep-going hook **did** fire and continue the run (budget 0 → 1 of default max 1, `src/agent/keep-going.ts:20,55-60,69-76`).
- `m01102` — assistant reply with a real tool call (compress). Tools were present and working.
- `m01133` — assistant text-only status again ("Continuing the subagent-collapse investigation… Next I'll read items()…"), no tool call.
- `m01134` — the user's "Why did you stop? I don't see done in the message." No continuation entry intervenes: with one continue already spent on this request, `decideKeepGoing` returns stop `cap` at the next text answer. (The cap stop-note task exists — `keep-going-hook.ts:83-92` writes "Stopped: the keep-going limit was reached. Send a message to continue." — but no note entry appears between `m01133` and `m01134` in this chat's refs; whether it rendered is unverified.)
- `m01135` — assistant explanation asserting the harness forced a no-tools reply. Given the code evidence above, that specific mechanism claim should be treated as the model's in-turn inference, not as established fact.

### Settled vs undecidable

Settled: the run ended because a text-only answer arrived after the single allowed keep-going continuation was already spent — ordinary harness behavior working as coded, presenting badly (bare status text, no DONE, no continuation, and apparently no visible cap note). Undecidable retrospectively: why those two assistant answers were text-only in the first place — a model choice to narrate-and-stop, or a round where tools were genuinely absent from its request (e.g. a transient empty tool loadout, which would need a concurrent settings/MCP event; none is on record). Distinguishing those needs per-request logging that does not exist today.

### Refined proposal (PLAN card updated)

1. **Log requests before anything else**: implement the `beforeProviderRequest` seam (zero implementers today) to log, per provider request, provider/model, tool count (and names), whether `tool_choice` is present, and thread-continue vs full request — same pattern as the `bc-nudge` decision log (PR #556). The next text-only stop then names its own cause.
2. **Verify the cap stop-note renders**: reproduce a cap stop in a fixture chat and confirm the "keep-going limit reached" note is visible; fix if the note task is being lost.
3. Continuation/surfacing decisions (auto-resume vs visibly parked) only after (1) shows whether text-only stops are model choices or missing-loadout rounds.
