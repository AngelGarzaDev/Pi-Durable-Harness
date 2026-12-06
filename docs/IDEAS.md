# IDEAS (discovery pass 2026-12-06, agent_b)

## Maybe now
- Dev stack may still run pre-merge code while main has the push-allow, ref-note and BW6 confined-bash fixes, so the user sees old behaviour until redeploy and live verification; observed in docs/STATE.md (browser check + deploy still open; host redeploy needed) and docs/PLAN.md (BW5/BW6 next step), benefit: merged fixes actually reach the user.
- STATE.md is 96 lines despite the under-60-lines rule and repeats stale merged items, making handoff slower and error-prone; observed by `wc -l docs/STATE.md` on agent/b-discovery-dev-verify, benefit: next agent or user can orient in one screen.
- Many UI items still say browser check needs sign-in (12+ hits for browser visual check, 14 for needs sign-in), so CSS/JS regressions can ship unseen; observed by grep in docs/STATE.md, docs/PLAN.md and docs/NOTES.md, benefit: fewer broken dialogs and buttons reaching the browser.
- runner/ is outside tsconfig.json, so a missing import (`tmpdir`) shipped and crashed confined bash only after deployment; observed in docs/PLAN.md BW6, benefit: typechecking runner/ would catch a whole class of runtime crashes before deploy.
- Several PLAN checkboxes look stale after merges (for example BW5 still unchecked while its text says merged), which hides what is really open; observed in docs/PLAN.md, benefit: the user and agents stop chasing closed work.

## For the user
- Prod runner bash needs approval to add `seccomp=unconfined` and redeploy prod; observed in docs/STATE.md Needs you and docs/PRODUCTION.md, benefit: prod bash tools work; size small but touches prod, so user decision first.
- Goal 14.5 live OpenAI/Meta check needs a user API key; observed in docs/PLAN.md 14.5, benefit: proves multi-provider chats work; size half a day including key handling, but needs the key.
- Tool-result stubbing policy needs a user decision before code; observed in docs/STATE.md agent_c entry, benefit: long chats cost less context; size medium, product trade-off.
- New features or changed defaults remain product decisions and are not started autonomously; observed in the discovery instruction, benefit: user keeps control of scope.
