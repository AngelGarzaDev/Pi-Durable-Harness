# Bug: Keep Going prods answers that are waiting on the user

- **Status:** open
- **Reported:** 2026-12-22 by user (in chat, via ask_user: "Keep Going appears to be interfering with the flow of conversations. This conversation is an example.")
- **Severity:** medium — the continuation fires instead of waiting, derailing conversational answers and spending the per-request continue budget on a prod the user never asked for
- **Area:** keep-going loop — `src/agent/keep-going.ts` + `src/agent/keep-going-hook.ts` (shared decision in `src/agent/review.ts`, stop line in `public/views/keep-going-view.js`)
- **Fixed in:** —

## Symptom

In this conversation (2026-12-22, agent_a chat): the user reported a bug by voice with no details; the assistant asked what the bug does and when it started — the correct blocked/needs-user branch of `KEEP_GOING_PROMPT` ("do not write DONE; explain what you need instead"). Instead of waiting for the answer, a `[Keep going]` continuation was injected and the assistant burned further rounds re-orienting instead of awaiting the user; the user had to supply the details through a structured prompt. The same shape was recorded earlier in the PLAN L214 incident (`docs/bugs/harness-tool-choice-stop.md`): text-only answers were prodded until the keep-going cap ended the run and the user had to nudge.

## Cause (code-confirmed)

`decideKeepGoing` (`src/agent/keep-going.ts`) has exactly four outcomes: DONE last line → stop `done`; empty → stop `empty`; at cap → stop `cap`; otherwise → continue with `KEEP_GOING_TEXT`. There is no awaiting-user case, so any conversational answer that ends by asking the user a question (or asking them to decide/provide something) is treated as unfinished work and prodded. `KEEP_GOING_PROMPT` already tells the model that blocked/needs-user answers must not end with DONE — the hook then punishes exactly that compliant answer with a continuation.

## Related work

- PLAN L214 item (3) — continuation contract. This report is new evidence for that item: the continuation decision must distinguish "mid-task progress text" from "answer addressed to the user, awaiting a reply".
- Card: `docs/agents/cards/KEEP-GOING-AWAITING.md` (claim `KEEP-GOING-AWAITING agent_a agent/a-keep-going-awaiting 2026-12-22`, claim commit `20222dc`).
