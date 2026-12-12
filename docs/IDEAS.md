# IDEAS (discovery pass 2026-12-06, agent_b; pass 2 same day)

## Maybe now — all closed 2026-12-06
- Dev stack pre-merge code: closed — dev verified healthy on 18787 via SSH; merges since build are docs/typecheck-only, no runtime gap.
- STATE.md over 60 lines: closed by DOC1 (now ~20 lines).
- Browser sign-in checks: closed by BG1 (SH2/FS2/FD4/resize/re-auth/G3 PASS on dev).
- runner/ outside tsconfig: closed by RT1 (PR #136).
- Stale PLAN checkboxes: closed by S2/G5/G3 ticks.

## For the user
- Prod runner bash needs approval to add `seccomp=unconfined` and redeploy prod; observed in docs/STATE.md Needs you, benefit: prod bash tools work; size small but touches prod, so user decision first. (superseded: shipped deploy/seccomp-runner.json is the compose default (one-compose change, PR #314; profile contents fixed in PR #319); PDW_SECCOMP=unconfined is fallback only)
- Goal 14.5 live OpenAI/Meta check needs a user API key; observed in docs/PLAN.md 14.5, benefit: proves multi-provider chats work; size half a day including key handling, but needs the key.
- Tool-result stubbing policy needs a user decision before code; observed in docs/STATE.md agent_c entry, benefit: long chats cost less context; size medium, product trade-off.
- New features or changed defaults remain product decisions and are not started autonomously; observed in the discovery instruction, benefit: user keeps control of scope.
