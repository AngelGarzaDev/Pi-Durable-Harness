# Bug: Keep Going prods answers that are waiting on the user

- **Status:** fixed — 2026-12-22, verified by targeted suites 51/51 + merged-tree suites 70/70, full-suite container baseline, independent review, and pinned-head CI (test+compose-config) at 6c5b1db and 5b0a84f
- **Reported:** 2026-12-22 by user (in chat, via ask_user: "Keep Going appears to be interfering with the flow of conversations. This conversation is an example.")
- **Severity:** medium — the continuation fires instead of waiting, derailing conversational answers and spending the per-request continue budget on a prod the user never asked for
- **Area:** keep-going loop — `src/agent/keep-going.ts` + `src/agent/keep-going-hook.ts` (shared decision in `src/agent/review.ts`, stop line in `public/views/keep-going-view.js`)
- **Fixed in:** PR #600 (merge `a1f2f55e1903554ef486109e751ba1a9d27cfc51`, pinned head `5b0a84fb308e1483ce648d83dbeb90feaf846fd5`; impl `6c5b1db37a773ad7686f4263c1b336e561b7b89a`)

## Symptom

In this conversation (2026-12-22, agent_a chat): the user reported a bug by voice with no details; the assistant asked what the bug does and when it started — the correct blocked/needs-user branch of `KEEP_GOING_PROMPT` ("do not write DONE; explain what you need instead"). Instead of waiting for the answer, a `[Keep going]` continuation was injected and the assistant burned further rounds re-orienting instead of awaiting the user; the user had to supply the details through a structured prompt. The same shape was recorded earlier in the PLAN L214 incident (`docs/bugs/harness-tool-choice-stop.md`): text-only answers were prodded until the keep-going cap ended the run and the user had to nudge.

## Cause (code-confirmed)

`decideKeepGoing` (`src/agent/keep-going.ts`) has exactly four outcomes: DONE last line → stop `done`; empty → stop `empty`; at cap → stop `cap`; otherwise → continue with `KEEP_GOING_TEXT`. There is no awaiting-user case, so any conversational answer that ends by asking the user a question (or asking them to decide/provide something) is treated as unfinished work and prodded. `KEEP_GOING_PROMPT` already tells the model that blocked/needs-user answers must not end with DONE — the hook then punishes exactly that compliant answer with a continuation.

## Resolution

Fixed 2026-12-22 in PR #600 (merge `a1f2f55e1903554ef486109e751ba1a9d27cfc51`, pinned head `5b0a84fb308e1483ce648d83dbeb90feaf846fd5`; impl `6c5b1db37a773ad7686f4263c1b336e561b7b89a`, docs `f76c622`, merge-updates `24370c9…`/`5b0a84f…`). `decideKeepGoing` now stops with reason `awaiting` when the answer's last non-empty line asks the user something (undressed trailing `?` or an awaiting phrase): order done→empty→awaiting→cap→continue, stop label "Stopped: waiting for your reply.", view line "Keep going stopped: waiting for your reply.", unions in `keep-going-hook.ts`/`review.ts`, prompt sentence. Evidence: new tests went red first (awaiting cases returned cap/continue), then targeted keep-going suites 51/51 and merged-tree suites 70/70 (×2 merge-updates), full suite 2338 = 2280 pass / 22 fail / 36 skipped (exact container baseline), independent reviewer APPROVE-WITH-NOTES (MEDIUM dressed-question fix applied+pinned; LOW phrase false-positive accepted+pinned — visible stop note, no prod loop; LOW review-PASS-on-awaiting e2e gap accepted, shared pure+hook paths pinned + CI typecheck), CI test+compose-config success at pinned heads `6c5b1db…` and `5b0a84f…` (zero-runs/dirty friction at `24370c9…` resolved by two merge-updates PR #599/#601). Claim released `3f4dcb65e13d09d1e27f50d0b68bed78e8315859` pushed to agent/shared-claims (ls-remote verified). Merges never deploy; live after owner redeploys from main by hand.

## Related work

- PLAN L214 item (3) — continuation contract. This report is new evidence for that item: the continuation decision must distinguish "mid-task progress text" from "answer addressed to the user, awaiting a reply".
- Card: `docs/agents/cards/KEEP-GOING-AWAITING.md` (claim `KEEP-GOING-AWAITING agent_a agent/a-keep-going-awaiting 2026-12-22`, claim commit `20222dc`).
