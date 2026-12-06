# STATE (2026-12-05)

## agent_a: message threads (merged in PR #76, 1994a3c)
- Threads on by default (src/message-threads.ts; PI_MESSAGE_THREADS=off rolls back). Tool-change thinking guard fixes HTTP 400 signature errors (src/harness.ts).
- Tests: npm test 566 pass. Live: scripts/threads-long-live.mts passes (see docs/NOTES.md 2026-12-05).
- Open: 429 on haiku cause (console needed); not deployed to docker; threads give latency only (no ITPM saving measured).

agent_a: sandbox path consistency (branch agent/a-sandbox-path). Bash in a folder chat now runs at /workspace/<folder>, the same path the file tools and the location line use. Prompt names no path; only the location line does.

## Current task (agent_a: Goal 13 browser tool, branch agent/a-browser-tool)
Done: browser tool built, tested (607 pass) and deployed to dev (healthz ok). Folder switch "Browser" (needs Orchestrator), /v1/browser in the runner, argv + public-address guards. Only 13.6's live haiku call is open, blocked by Anthropic credit (see Needs you). PR #100 open (head bdab097, tests 631 pass) but the GitHub API merge returns 404 with the push token — merge blocked, see docs/NOTES.md 2026-12-05 Goal 13 PR #100. Owner merge of PR #100 finishes Goal 13.

(Goal 14 multi-provider done earlier: PR #86 merged as a2c129c, suite 586 pass. Open item 14.5 live OpenAI/Meta check needs a user key — see Needs you.)

## How to run
- npm run typecheck && npm test
- Dev deploy: docker compose up -d --build; curl -s http://127.0.0.1:8787/healthz returns ok.
- Live sandbox check: scripts/live-sandbox-check.mjs (see NOTES 2026-12-05).

## Known / open
- Scroll-follow (agent/scroll-follow, PR #66 merged) not checked in a real browser.
- `ps` missing in runner image (pre-existing, harmless).

## Needs you
- Top up Anthropic credit, then re-run scripts/live-browser-check.mjs for Goal 13.6 (live haiku call failed 400 "credit balance is too low", cost 0). Until then the tool path is covered by the faux-model e2e + live /v1/browser route.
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
- Verified (Orchestrator granted 2026-12-05): typecheck clean; targeted folder-delete tests 15/15 pass; full suite 615 tests, 602 pass, 5 fail, 8 skipped. The 5 fails are the known pre-existing bwrap-env failures (runner-mcp / runner-mcp-sandbox), same as clean main. Bash bug report: docs/BUG-BASH-SANDBOX.md.
- Next: commit, PR, merge. Browser visual check needs sign-in.
