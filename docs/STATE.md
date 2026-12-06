## agent_b: do not reboot existing Pi Durable stack (2026-12-06, branch agent/b-discovery-dev-verify)
- User instruction: the existing Pi Durable stack is this harness; do not reboot/restart/recreate/stop any container in that stack under any circumstances. AGENTS.md updated (gitignored/local-only), so this STATE/NOTES record is the durable copy.
- Read-only DV1 check already done: TrueNAS checkout at 7802d32; healthz ok; app container healthy; app image created 2026-12-06T00:14:37-06:00 (after PR #134 merge 00:11:01-06); container files confirm the fix (public/app.js `msg.reauth` count 2, line 1530 clears stale error on unlock/save; src/server.ts `reauthRefusal` line 801 and push-allow refusal line 1157).
- The earlier `docker compose up -d --build` restarted the app at 13:58:27Z before this instruction; do not repeat it. Remaining DV1 items (live WS push-allow-set refusal shape; BW6 confined bash with Orchestrator off) need a separate clearly labeled dev stack if a running stack is required; do not use or reboot the existing harness stack.
- Next step: either create that separate dev stack from main 7802d32 for the remaining live checks, or mark DV1 blocked by the no-reboot instruction. No secrets printed.

## agent_b: push-allow sticky-error FIXED (2026-12-06, branch agent/b-push-allow-fix)
- Fix: refusal now carries reauth:true (reauthRefusal) and the client clears the stale error status on unlock/save. Tests: push-allow-ws asserts the refusal shape; targeted 20/20; full suite 643 pass / 27 known runner-env fail. Browser check + deploy still open. See NOTES 2026-12-06 agent_b push-allow sticky-error fix.

## agent_b: push-allow error-sticky bug noted (2026-12-06, branch agent/b-push-allow-note)
- User report: "Pushes without asking" showed `error: Enter the app token again to change push permissions.`; after entering the token and setting it, the message never went away. Noted in NOTES 2026-12-06 with suspected cause (missing `reauth:true` + sticky status line). Not reproduced or fixed yet — needs a fix task with a test.

## agent_b: goals 1-3 done + Docker-on-TrueNAS permission (2026-12-06, branch agent/b-agents-docker-permission)
- Goals 1-3 verified complete and merged to main (PR #131, merge commit 8a5cb4c): turn-limit notice, steer timing, review tasks. Goal tests 15/15; full suite 621 pass / 27 known runner-env fail / 14 skipped; fresh typecheck run still needed (sandbox typescript-go panic).

## agent_b: ref-note parroting fix MERGED (PR #123, merge commit 69916768)
## agent_a: scheduled/recurring events (SE1 DONE, branch agent/a-scheduled-events, 2026-12-05)
- Implemented per docs/PLAN.md SE1: src/schedule.ts (next-run maths for every/daily/weekly with IANA zones, latest-only catch-up, schedules.json persistence), tick + CRUD in src/server.ts (30s tick, followUp submit, per-occurrence requestId), UI in the Chat options popover. Suite 684 pass, typecheck clean. Browser-verified on dev; next PR to open/merge.
- Live check PASSED 2026-12-05 after top-up (see PLAN SE1 note + NOTES).

- In main as of 2026-12-06. Ordinary requests no longer carry the '[billion-context] Valid refs...' user note; acp_status reports the range on demand.
- Remaining: host redeploy of dev docker (docker compose up -d --build) so live chats stop receiving the injected line; no docker available in this sandbox. This chat still shows the line because it runs the old deployed code.


## agent_a: Chats column + Settings redesign (CH1, branch agent/a-chats-settings-redesign)
- CSS-only redesign of the Chats sidebar and Settings dialog in the MA2 style (ghost interactions, hairlines, quiet section labels, settings checkboxes are switches). No JS/markup behaviour change. tests/chats-settings.test.ts (8 tests); suite 668 pass, typecheck clean. Before/after screenshots in docs/redesign/chats-settings/. Browser-verified on real dev (connected, no console errors, chat switching, switch toggle, Settings close, 400px no overflow). Anthropic credits still too low for live calls (see MA2 note).


## agent_a: message threads (merged in PR #76, 1994a3c)
- Threads on by default (src/message-threads.ts; PI_MESSAGE_THREADS=off rolls back). Tool-change thinking guard fixes HTTP 400 signature errors (src/harness.ts).
- Tests: npm test 566 pass. Live: scripts/threads-long-live.mts passes (see docs/NOTES.md 2026-12-05).
- Open: 429 on haiku cause (console needed); not deployed to docker; threads give latency only (no ITPM saving measured).

agent_a: sandbox path consistency (branch agent/a-sandbox-path). Bash in a folder chat now runs at /workspace/<folder>, the same path the file tools and the location line use. Prompt names no path; only the location line does.

## Current task (agent_a: keep-going DONE fix, branch agent/a-keep-going-test)
Fixed the "finished task prodded to keep going" bug: lenient DONE detection + neutral continuation (see PLAN 11.7). Tests 634 pass (re-verified after merging main dd67926), dev deployed, two live haiku checks passed. Merging PR #106.

Goal 13 browser tool fully done (PR #100 merged as 71a2fee, PR #104 as 4a83bfd; live haiku check passed 2026-12-05).

(Goal 14 multi-provider done earlier: PR #86 merged as a2c129c, suite 586 pass. Open item 14.5 live OpenAI/Meta check needs a user key — see Needs you.)

## How to run
- npm run typecheck && npm test
- Dev deploy: docker compose up -d --build; curl -s http://127.0.0.1:8787/healthz returns ok.
- Live sandbox check: scripts/live-sandbox-check.mjs (see NOTES 2026-12-05).

## Known / open
- Scroll-follow (agent/scroll-follow, PR #66 merged) not checked in a real browser.
- `ps` missing in runner image (pre-existing, harmless).

## Needs you
- Prod runner (pi-durable-prod-runner-1): bash is refused because deploy/production/compose.yaml lacks seccomp=unconfined. Approve adding it and a prod redeploy (docs/PRODUCTION.md). Details in docs/NOTES.md 2026-12-05 prod bash entry.
- Goal 14.5: provide an OpenAI and/or Meta (Muse) API key (browser: Settings → Provider keys, or secret files openai_api_key/meta_api_key) so a live chat on each provider can be checked. No key is stored in the repo.

## agent_b: taller settings page (branch agent/b-settings-height-clean)
- Global settings dialog CSS (public/index.html) is taller and shrinks on small screens. Suite run on this branch before PR.
- Browser visual check still open (needs sign-in).

## agent_c: tool blocks and tool-result history (branch agent/c-tool-view, worktree /var/home/angel/Pi/durable-web-tool-view)
- Request 1 DONE and committed (e92e42e): long tool-call/result blocks collapse (public/tool-view.js). Suite 577 pass.
- Request 2 DONE as a determination (NOTES 2026-12-05 agent_c): tool results are resent in full until folded or compacted; recommend stubbing old results in batches at a threshold; no code change. Needs user decision.
- Merged: PR #82, merge commit 653742f (NOTES 2026-12-05 agent_c). Not deployed. Browser check of the collapse still open.
- Next (needs user): decide the tool-result stubbing policy (NOTES 2026-12-05 agent_c) before any code.

## agent_c: compress ref fix (2026-12-05)
- Done: PR #84 merged (b033e86). Model gets a "Valid refs in this chat" note each request; out-of-range error names the valid range. Live check passed (haiku-5-5).
- Next: per-message ref tags (BILLION-CONTEXT-PORT §2); decision on stubbing old tool results; browser check and dev deploy of tool-view collapse (PR #82).

## agent_b: working indicator (merged PR #93, 4a92f0f3; docs PR #94, 3794b96)
- Done: server-driven working indicator (src/working.ts, public/working-view.js). Working tests 9/9; full suite had 5 pre-existing bwrap-env failures (same on clean main). Stale PR #91 still needs manual close in GitHub UI. Browser visual check not done (needs sign-in).

## agent_b: confinement docs C6 (branch agent/b-confinement-docs)
- Docs only: DESIGN.md confinement section rewritten for the shipped bwrap sandbox + per-folder internet egress proxy; NOTES entry added; PLAN C6 ticked. Verified: typecheck exit 0; npm test 600 tests, 587 pass, 5 fail (pre-existing bwrap-env, same on clean main), 8 skipped. Next: commit, PR, merge.

## agent_b: folder settings redesign (branch agent/b-folder-settings)
- Done: #wsdlg grouped into Model and limits / Tools and access / Rules / Files sections (public/index.html CSS + markup only; no app.js/server change). Tests: tests/workspace-dialog.test.ts (5). Full suite 605 tests, 592 pass, 5 pre-existing bwrap-env fail, 8 skipped.
- Open: browser visual check of the folder dialog (needs sign-in). PR/merge pending.
- Merged: PR #97 (merge commit e74c122). Still open: browser visual check of the folder dialog (needs sign-in).

## agent_b: folder delete (branch agent/b-folder-delete)
- Done: WS `folder-delete` (Option 1: runner files deleted, chats hidden with history kept, settings/pins/grants/voice dropped, re-auth + typed-name confirm). Files: runner/folder-delete.ts, runner/server.ts, src/folder-delete.ts, src/server.ts, public/index.html, public/app.js. Tests: tests/folder-delete.test.ts, tests/folder-delete-ws.test.ts, tests/workspace-dialog.test.ts (5 sections).
- Verified (Orchestrator granted 2026-12-05): typecheck clean; targeted folder-delete tests 15/15 pass; full suite 615 tests, 602 pass, 5 fail, 8 skipped. The 5 fails were the known pre-existing bwrap-env failures (runner-mcp / runner-mcp-sandbox), same as clean main. Bash bug report: docs/BUG-BASH-SANDBOX.md.
- Merged: PR #99 (merge commit 090f9f7). Browser visual check still pending (needs sign-in).

## agent_b: bwrap bash fix (branch agent/b-bwrap-fix)
- User chose Option 1 (keep fail-closed, fix deployment): runner/sandbox.ts now uses --unshare-user-try; compose.yaml + deploy/production/compose.yaml runner gets cap_add SYS_ADMIN (prod also seccomp=unconfined, previously missing).
- Root cause: host blocks unprivileged user namespaces, so bwrap could not create namespaces non-root without CAP_SYS_ADMIN. Probe still fail-closed if neither works. Details: docs/BUG-BASH-SANDBOX.md (Resolution).
- Verified: typecheck clean; npm test 616 tests, 603 pass, 0 fail, 13 skipped (bwrap-dependent MCP tests now skip in envs where the sandbox probe cannot run, instead of failing).
- Merged-main retest: typecheck clean; full suite 632 tests, 619 pass, 0 fail, 13 skipped with exec-capable TMPDIR (default /tmp is noexec here, causing 2 pre-existing runner-browser fails).
- Merged: PR #103 (merge commit 2f9a7cc, head 92b0ea3). Redeployed by user per README Updating steps, but confined bash still refused — so cap_add alone does not reach the non-root runner user.
- Evidence (TrueNAS runner, uid 3013): CapBnd 0x200000 (SYS_ADMIN in bounding set) but CapEff 0 in /proc/1/status; manual bwrap probe: Permission denied, exit 1. Fix on branch agent/b-bwrap-setcap: Dockerfile runner stage `setcap 'cap_sys_admin+ep' /usr/bin/bwrap` (+ libcap2-bin), tests/runner-image.test.ts, compose/prod comments. Verified with Orchestrator on: typecheck clean; full suite 634 tests, 621 pass, 0 fail, 13 skipped.
- Merged: PR #107 (merge commit 3e15631, head c1fd375). Redeployed by user: getcap showed `cap_sys_admin=ep` (new image running) but confined bash still refused — file cap is a dead end for bwrap (one-off: "Unexpected capabilities but not setuid"; compose no-new-privileges would block it; exec EPERM without SYS_ADMIN in bounding set). docker inspect confirmed AppArmorProfile `docker-default` (its profile blocks namespace creation). One-off proof: cap-free bwrap copy + apparmor=unconfined + seccomp=unconfined printed `sandbox-ok` (user ran it 2026-12-06).
- BW5 fix implemented on branch agent/b-bwrap-apparmor: compose.yaml + deploy/production/compose.yaml runner `security_opt` adds `apparmor=unconfined`; `cap_add: [SYS_ADMIN]` and Dockerfile setcap/libcap2-bin removed; tests/runner-image.test.ts rewritten to pin that. Docs updated (PLAN BW5, NOTES, BUG report addendum). Verified (Orchestrator on): typecheck clean; full suite 637 tests, 624 pass, 0 fail, 13 skipped (exec-capable TMPDIR).
- Merged: PR #112 (merge commit 4aa2d5a, head 55f88cb). User redeployed: sandbox probe now passes, but confined+internet bash crashed with `ReferenceError: tmpdir is not defined at egressSetup (/app/runner/server.ts:309)` ("runner closed the connection before the command finished"). Latent bug, never reached before (probe failed first); durable-web folder has internet on so egressSetup runs.
- BW6 fix implemented (branch agent/b-bwrap-tmpdir): runner/server.ts adds `import { tmpdir } from "node:os"`; regression test in tests/runner-confine.test.ts (confined + internet:true runs `pwd`, gated on bwrapOk). Why missed: tsconfig.json includes only src/ so runner/ is never typechecked, and egressSetup had no test. Verified (Orchestrator on): typecheck clean; runner-confine 10/10; full suite 644 tests, 639 pass, 2 fail, 3 skipped (2 fails = pre-existing runner-browser noexec, pass 11/11 separately with exec-capable TMPDIR). Merged: PR #116 (merge commit 4556fe6, head a4be99d). Next: user redeploys dev docker, then confined bash check with Orchestrator off.
- Merged: PR #103 (merge commit 2f9a7cc, head 92b0ea3). Next: redeploy dev docker and confirm confined bash runs. If SYS_ADMIN does not take effect for the non-root runner user on this host, operator must allow unprivileged userns.

## Main area redesign (agent_a, branch agent/a-main-area-implement - MA2 DONE, merging)
- Implemented exactly per docs/redesign/MAIN-AREA-REDESIGN.md: slim header + status dot, Chat options popover, Sign out in Settings, one column, one-line tool rows, Steer/Stop only while busy. Files: public/index.html, public/app.js, public/tool-view.js (+toolSummary), new public/status-view.js, src/server.ts (PUBLIC_FILES), tests/main-area.test.ts + tests/status-view.test.ts.
- Verified: typecheck clean, TMPDIR=/var/tmp npm test 660 pass / 0 fail (baseline 648). Browser checklist (real dev via cookie proxy, see NOTES): all pass except the live tool run - Anthropic credit balance too low (400, needs user top-up). Busy/Steer/Stop caught by 50ms polling, tool rows + branch from real entries, 400px via CDP (no overflow, one-line header).
- Neighbouring test note: dev is deployed with the new code (docker compose up -d --build, healthz ok).
