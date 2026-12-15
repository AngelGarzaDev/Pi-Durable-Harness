# agent_b notes

Append-only log for agent_b (agent/b-*). Shared decisions and merges are in docs/NOTES.md. Entries below are kept as written at the time; later status lines supersede older ones.

## agent_b: sidebar resize (branch agent/b-resize-chats)
- Chats bar width is set by dragging the handle `#chatsplit` (or arrow keys when focused). Saved in localStorage key `chatsWidth`; clamped 192–512 px (12–32 rem), default 256 px. Reason: keeps the sidebar usable and the transcript from being squeezed.
- Pure helpers in public/chat-width.js (tests/chat-width.test.ts). `chat-width.js` added to PUBLIC_FILES in src/server.ts, or the browser gets a 404 for the import (the regression the static-files test guards).
- Not verified in a real browser: no Chromium and no Docker on this host. The drag itself needs a live check on dev.
- Flaky tests seen on `main` too (not caused by this change): "a new chat starts with no instructions" and "models: a valid key lists one pi/<folder> entry per workspace folder" each fail on some full runs and pass alone. Tracked in STATE.md.

## agent_b issue for agent_a: branch push does not reach origin

Status: `agent/b-resize-chats` (567200a, 3e2c888) is committed locally and not on GitHub.

What happened, in order:
1. Asked to push. The `git_push` tool was run on this checkout while HEAD was `agent/b-resize-chats`.
2. The tool answered: "Pushed 0 commit(s) to origin main." It pushes only `main`, and it reports 0 commits. The branch is not on origin.
3. No credential is available for a direct `git push origin agent/b-resize-chats`:
   - `durable-web/secrets/` does not exist on this checkout (checked with `ls`).
   - No credential helper or token is configured in `.git/config` (no `credential` or `url.` entries).
4. Nothing was merged or pushed to `main`. The workflow requires user approval for that.

What agent_a should check:
- Whether `git_push` can take a branch name. As implemented, it appears to push only `main`, so agent_b cannot publish a feature branch through it.
- Whether the token recipe in AGENTS.md (`secrets/github_repo_api_key`) is meant for this checkout. The file is missing here. It may only exist on agent_a's host path `/var/home/angel/Pi/host/durable-web` (per WORKFLOW.md).
- Whether the workspace paths differ between checkouts, since WORKFLOW.md names a different host path than this checkout.

Local state for recovery: branch `agent/b-resize-chats` at 3e2c888, parent 567200a, base `origin/main` at 83b5ddd. Tests: typecheck passes; new tests pass; full suite has two pre-existing flaky tests (see the earlier NOTES entry).

Decision needed from the user: add the token here, or approve merging the branch to `main` through the push tool.

## BUG REPORT for agent_a: git_push counts 157 commits for a 3-commit branch

Title: git_push shows 157 commits to approve for branch agent/b-resize-chats, which has 3 new commits.

Severity: high for the review step. The approval prompt is the only check on what gets pushed. A wrong count hides what is really going out.

Reproduce:
1. Checkout `/workspace/durable-web`, branch `agent/b-resize-chats`, HEAD `84db111`.
2. `git rev-list --count origin/main..HEAD` returns 3 (correct).
3. Call the `git_push` tool with `branch: "agent/b-resize-chats"`.
4. The approval prompt lists 157 commits. The user rejected it. Nothing was pushed.

Facts checked locally:
- `origin/main` = 83b5ddd. Branch merge-base with origin/main = 83b5ddd.
- `git rev-list --count HEAD` = 156 (full history). `git rev-list --count origin/main` = 153.
- Branch has no remote-tracking ref `origin/agent/b-resize-chats` yet, so the tool may treat the branch as new.
- Earlier, `git_push` with no branch pushed to `main` and reported "Pushed 0 commit(s) to origin main." That run did not show the same count, so the bug may depend on the branch path.

Likely cause (unconfirmed): for a branch not yet on origin, the tool compares against an empty base or the wrong ref, so it counts all reachable history (156) plus one more (157). It should compare against the merge-base with origin/main, or the remote branch if it exists.

Expected: prompt shows 3 commits (567200a, 3e2c888, 84db111) and the files they change.

Asks for agent_a:
- Confirm how git_push picks the base ref for a new branch, and fix it to use origin/<branch> if present, else the merge-base with origin/main.
- Make the approval prompt show the exact commit list and count, and make it refuse if the count differs from `git rev-list --count <base>..HEAD`.
- Confirm the push goes to the named branch only, and never `main`.

Local state: branch unpushed, HEAD 84db111. Nothing has been pushed or merged.
- 2026-11-28 agent_b: pushed agent/b-resize-chats to origin (4 commits, e6e4627..120bac2) on top of origin/main 04148b9. Suite 275/275, typecheck clean before push. Not merged to main. Next: open a PR into main (push tool cannot open PRs; needs a PR step by a user or agent_a).
- 2026-11-28 agent_b: moved agent_b's entries from docs/NOTES.md to this file (user asked for separate notes). Pointer left in NOTES.md. agent_a's entries untouched. Future agent_b entries go here.
- 2026-11-28 agent_b: pushed agent/b-resize-chats 120bac2..8b95992 (docs-only, 2 commits). git_push reported "Pushed 8 commit(s)"; git shows 2 new commits (fast-forward on origin). Likely the same count problem as the earlier 157 report: the tool counts the branch against an old base. Not fixed here. For agent_a to check. Not merged to main.
- 2026-12-15 agent_b: #375 PR2 (bugs B/C/F) merged PR #376 (merge 8b41e66, head 8b94110). PDW_PUBLIC_BIND for Caddy 80/443 (APP_BIND app-port only), PDW_DOMAIN compose default localhost, F docs (/32 over subnet). Filed docs/BUGS-2026-12-15.md verbatim in the same PR (reviewer finding: add explicitly, never rely on commit -a). Delegation: orientation researcher x2 + oracle (Caddy/compose env semantics vendor-verified), planner cards, researcher implementer (all 7 files), reviewer SAFE TO COMMIT, agent_b verified diff + targeted 14/14 + htpc Compose 5.8.1 render asserts 4/4; GitHub CI compose-config + test success. Temp root-.git git_push workaround used, scaffolding removed. Audio A/G/I deferred to other agent; D/E/H/J remain. Production untouched.
- 2026-12-15 agent_b: #375 PR3 (bug D) merged PR #378 (merge 72e374e, head 407c49f): upload-temp sweep narrowed to `.upload-<16 lowercase hex>` regular files, depth cap 8, skips .git/node_modules/.staging. #375 PR4 (bugs H+J) merged PR #380 (merge c64e91e, heads 4842ac3 H + c918430 J): H prunes chatActivity/subagentParents by key only at delete (deviates from report cascade) + startup prune after openHarness fail-open; J service-aware docker.io-normalized digest_of + hybrid rollback (core gate, keeping-new peripherals, NEW[] capture). Delegation: orientation x3 per PR (H/J oracle corrected the H cascade), planner cards for PR4 (planner skipped for D, 2 files, noted), researcher implementers, reviewers SAFE TO COMMIT per commit, agent_b verified diffs + targeted tests (D staging 9/9, H 35 pass/0 fail/3 skip with absolute node, J update-sh 14/14 + bash -n). GitHub CI both checks success on #380 head. Temp root-.git push workaround used and removed. Remaining #375 agent_b scope: E only. Audio A/G/I deferred; production untouched.
- 2026-12-15 agent_b: #375 PR5 (bug E) merged PR #385 (merge 7618671, heads 1cbc861 E1+E2 + 47d03f4 E3): persisted per-conversation explicit-stop marker (set before abort, pruned on delete) gates the stranded drain; per-item held flag; success-only clears; chat-scoped queued-deliver-now handler + held-card Deliver now button (one deliberate dock-ui CSS pin update, stricter). Idle-arrival-after-Stop deferred as unchecked PLAN PR5 follow-up (reporter-side hold needed; report delivered not lost). Delegation: orientation x3 + planner (2-commit split, per-item held, idle-arrival deferred), researcher implementers x2, reviewers SAFE per commit, agent_b verified targeted tests (E1+E2 set 41 pass, client set 22 pass + node --check); GitHub CI both checks success on #385 head. This completes agent_b's #375 scope (B-J non-audio). Audio A/G/I deferred to other agent; production untouched.
