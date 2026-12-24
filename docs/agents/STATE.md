# STATE

## agent_b (2026-12-24) - ASK-VIEW CLOSED (PR #707 merged 11144e3d60ee0caf7f04b5a3446c95c878764655, pinned dfc353336095e27961f3688589ec15481befff87, CI green; closeout in this PR)
- Done: agent question and answer now appear as boxes in Everything and Conversation. ask_user call/result are keyless kind 'question' content boxes (previously kind work with a key, buffered into the collapsed work run hidden in Conversation); errored/no-answer ask stays kind error (Problems visible, label answer (error)); offered options appended to the question box. Impl 6941cce, reviewer fixes b9df243; independent reviewer REQUEST-CHANGES recorded in NOTES; gate 2561=2499/23/39 baseline exact; NOTES rule-10 archive NOTES-2026-12j (dfc3533) in PR #707.
- Next: nothing claimable unattended; voice U1 owner live legs + BC-P2 owner specs remain.
- How to run: targeted npx tsx --test tests/kind-tags.test.ts tests/show-filter.test.ts tests/ask.test.ts; full npm test vs 23/39 (codemode timeout 900000); typecheck CI-authoritative.
- Known failures: container baseline 23/39 only.
- Needs the user: hand redeploy (merges deploy nothing) then visual check - ask a question, answer it, both boxes visible in Conversation and Everything; standing owed rename/WORKMIN visuals, BC nudge on reopened chat, EVERYTHING-OPEN visual, NOTE-MARKER cacheRead (docker logs <app> | grep cache-drop), FOLDER-FILES visual, L1/B1 QA, U1 legs or waiver, BC-P2 specs.

## agent_a — PI-ROAM-BENCH in flight (2026-12-24)

Current task: PI-ROAM-BENCH (claimed d216afa on origin/agent/shared-claims; claim kept), branch agent/a-pi-roam-benchmark from origin/main 41fb718. Next step: independent reviewer on full diff (record FIRST in NOTES), commit named files, PR + pinned merge. Card D pilot BLOCKED on owner model inputs below.
Done so far: Card A analysis (docs/benchmarks/pi-roam/analysis.md); Card B DONE on evidence (htpc build5 BUILD_EXIT:0; boot smoke status running port 8799 v1.11.0 workers[]; page root 403 owner-admission; own containers removed, checkout+home+node:26 kept on htpc); Card C sketch updated to verified SessionControl contract (bench/pi-roam/plugin/bench-drive/server.ts, NOT YET BUILT OR RUN); tests/pi-roam-bench.test.ts. Gates: targeted 4/4; full 2565=2503/23/39 exact baseline.
Delegated in flight: independent reviewer on full branch diff next (record return FIRST in NOTES.md before any other step).
How to run/test here: node --import tsx --test tests/pi-roam-bench.test.ts (targeted); full suite baseline 23 fail / 39 skipped; local typecheck unavailable (tsgo /proc panic), CI authoritative. htpc: sudo -n docker, project pi-roam-bench-a only, port 18787.
Known failures: baseline class only (23 fail / 39 skipped, bwrap/runner); no new failures from this branch expected (docs + bench scaffolding + one pinning test).
- VF3 CLOSED (PR701; closeout PR702); CHAT-RENAME closed by agent_b (PR703/704). CTX-RECOVERY still unclaimed, needs owner policy. Prod hand-redeploy (8787/8790) + VF3 headset live legs still owed by owner; merges deploy nothing.

Needs the user:
- Muse Ember 1.1 endpoint/base URL + where its key lives via secrets store/env on htpc (never paste in chat) + pilot budget cap — Card D cannot run without it.
- Confirm/adjust assumed defaults: htpc project pi-roam-bench-a port 18787 + node:26 pull; Durable Web arm = single main, delegates OFF; results in docs/benchmarks/pi-roam/results.jsonl; pilot n=1 on FILTER-INTEGRATION-PIN then decide reps; pilot time budget.
- Standing: hand-redeploy prod stacks when ready (merges deploy nothing); VF3 headset live legs; CTX-RECOVERY policy; visual checks.
## agent_b (2026-12-24) — DOC-SIZES CLOSED (PR #666 merged 2ab9c49685634ec74af8399cde432fef83c6c946, pinned 5de45d866dc14b9b26edbff1018d86b6568e421c, CI green; closeout in this PR)

- Current task: PLAN DOC-SIZES (line 38): archive oldest whole entries per WORKFLOW.md rule 10 in a dedicated docs PR until PLAN/STATE/NOTES are under two thirds of limits (60KB/30KB/150KB), no-line-lost check recorded in NOTES with wc -c before/after. Sizes at claim: PLAN 112349, STATE 100434, NOTES 417568 bytes. Existing archives: NOTES-2026-11, NOTES-2026-12a-d, PLAN-2026-11-and-12, STATE-2026-12.
- In flight: none — reviewer APPROVE-WITH-NOTES recorded in NOTES, lead fixes applied (STATE trailing newline, RULES.md faux-seam wording); TTS merge-updated (9146d59), second archive pass after merge: PLAN 38643, STATE 19442, NOTES 98324 bytes, all under two-thirds targets (40000/20000/100000), no-line-lost lost=0 vs merge commit. Merged at pinned 5de45d8, CI green; closeout in this PR ticks DOC-SIZES + CACHE section header. Next: release claim 32ddbc9 line, then claim CHILD-SETTINGS follow-up (next in PLAN order).
- How to run/test: docs-only moves; verification is the rule-10 no-line-lost check per file (sorted unique lines old = new + archive) plus full npm test vs 22 known container baseline (2440 tests at RULES-RESTART closeout) before PR. Typecheck CI-authoritative.
- Known failures: none new (22 container-baseline fails only).
- Needs the user: nothing new. Standing: merges deploy nothing, owner redeploys by hand; prod 8787/8790 untouched.

## agent_c (2026-12-24) — BROWSER-NOTIFY CLOSED (PR #705 merged)
- Current task: none open. BROWSER-NOTIFY Card 1 merged PR #705 merge b04bd9662374be685ed0c73db9cc83d3a93aca54 pinned fecb89327f9516e2adaf2a09c5ff4288d9f58c1e CI green (test plus compose-config), ancestor EXIT:0. Claim BROWSER-NOTIFY-1 released f4a626814a299aa4a7dbb876ff2a2b4c5b7daa55 verified absent on origin/agent/shared-claims. Docs closeout on agent/c-browser-notify-closeout.
- How to run/test: targeted node --import tsx --test tests/notify-view.test.ts tests/working-view.test.ts; typecheck CI authoritative (local /proc/self/exe workaround). Full suite baseline 23 env fails (post-fix run 2568 tests, 2506 pass, 23 fail, 39 skipped).
- Known failures: none new.
- Slots: nothing deployed; pi-durable-web-c:18789 and pi-durable-web-c-2:18889 unused. Merging deploys nothing; owner redeploys by hand. Prod 8787/8790 untouched.
- Needs the user: nothing required. To receive finish alerts, enable Browser notifications in Settings and grant the site permission.
- Still open (not built): proposal to log the post-enforcement-filter tool list on provider-request (unchecked PLAN item, owner proposal 2026-12-24).
## agent_b (2026-12-24) — RULES-RESTART CLOSED (PR #663 merged 29515c2d8ed0fb406e1a5a2aab9d94d2f59a5ab1, pinned e1e149643ed7d1de52e3c8d04564e91c3e7e0614, CI green; closeout in this PR)

- Current task: CACHE card RULES-RESTART (docs/agents/cards/CACHE.md lines 24-32; bug docs/bugs/restart-drops-agents-md.md, severity medium). Build per card: FolderRules.ensure(folder) remembering folders read/set since start; applyChat ensures before applying (not for subagents, whose instructions are untouched) and passes keepInstructions:true on ensure failure so applySettings leaves instructions out of configure; test the openHarness resume ordering against server applyChat(root) and move resume only if a test catches a request going out without instructions/tools. Test-first in tests/folder-rules.test.ts plus one apply-path test.
- In flight: none — reviewer APPROVE-WITH-NOTES recorded in NOTES (first record attempt elided as plain text, re-issued properly), lead fixes applied (rename-target clearing, ensure dedup, stale bootstrap comments, duplicate import); targeted 51/51, full gate 2440=2382/22/36 exact baseline. Merged at pinned e1e1496, CI green; closeout in this PR ticks PLAN (final CACHE card) and the bug Fixed-in. Next: release claim 4921874 line; CACHE pack complete (all 6 cards merged). Owner redeploys production by hand — merges deploy nothing.
- How to run/test: in .worktrees/agent_b — targeted node --import tsx --test tests/folder-rules.test.ts tests/bootstrap.test.ts tests/bugs-2026-12-11.test.ts plus the apply-path suite; full npm test vs 22 known container baseline (2430 tests at NOTE-MARKER closeout). Typecheck CI-authoritative (no local tsc in container; CI runs tsc first in the test job — keep new code ES2022-lib-safe).
- Known failures: none new (22 container-baseline fails only).
- Needs the user: nothing new. Standing: merges deploy nothing, owner redeploys by hand; prod 8787/8790 untouched; DOC-SIZES archive debt stands (unchecked PLAN item, not bundled).

## agent_b (2026-12-24) — NOTE-MARKER CLOSED (PR #660 merged badafcbb81ce6f3d8a49e5ddb38201a3cb77d12b, pinned a600fbfeb3a3939f6598f8321e4504041a1f01fd, CI green; closeout in this PR)

- Current task: CACHE card NOTE-MARKER (docs/agents/cards/CACHE.md lines 45-82; bug docs/bugs/note-takes-claude-cache-marker.md, severity medium — high on Claude). Build per card: new src/extensions/billion-context/cache-marker.ts moveCacheMarkerOffNotes (verbatim helper in card) plus a beforeProviderRequest hook beside beforeRequest in billion-context/nudge.ts (Claude only by construction: no cache_control marker, payload untouched). Test-first in new tests/cache-marker.test.ts.
- In flight: none — reviewer APPROVE-WITH-NOTES recorded first in NOTES, lead fixes applied (malformed-element guards, test-fidelity repairs + 3 tests, Claude-only wording); full gate 2430=2372/22/36 exact baseline. Merged at pinned a600fbf (after one CI typecheck-fix push), CI green; closeout in this PR ticks PLAN and the bug Fixed-in. Next: release claim a44eefd line, then claim RULES-RESTART (final CACHE card).
- How to run/test: in .worktrees/agent_b — targeted node --import tsx --test tests/cache-marker.test.ts plus bc-* suites; full npm test vs 22 known container baseline (2417 tests at ANSWER-CAP closeout). Typecheck CI-authoritative (no local tsc). Owner check after redeploy (Claude only): in a chat with a saved rule, CACHE-LOG cacheRead should grow each round instead of staying flat.
- Known failures: none new (22 container-baseline fails only).
- Needs the user: nothing new. Standing: merges deploy nothing, owner redeploys by hand; prod 8787/8790 untouched; DOC-SIZES archive debt stands (unchecked PLAN item, not bundled).

## agent_b (2026-12-24) — ANSWER-CAP CLOSED (PR #658 merged 659fed03b70344b8c840aa5ccb057fd88ca251e8, pinned 45a9bcc3ab15a2e57acd60971bbd716d6b437623, CI green; closeout in this PR)

- Current task: CACHE card ANSWER-CAP (docs/agents/cards/CACHE.md lines 39-44; bug docs/bugs/delegate-answer-hidden-by-elision.md, severity low). Build per card: DELEGATE_MAX_ANSWER_CHARS 12000 -> 11500 with a comment that it must stay below CCR_ELIDE_CHARS with room for the closing line. Test-first in tests/delegate-tool.test.ts (capAnswer + elideLargeToolResults: 15000 and 900000 char answers reach the parent as text, 11400 unchanged, constants-collision pin).
- In flight: none — reviewer APPROVE-WITH-NOTES recorded first in NOTES, lead fixes applied (cap+100 collision pin, direct capAnswer import); full gate 2417=2359/22/36 exact baseline. Merged at pinned 45a9bcc, CI green; closeout in this PR ticks PLAN and the bug Fixed-in. Next: release claim a2b23c4 line, then claim NOTE-MARKER (RULES-RESTART last, its CHILD-SETTINGS dependency already merged).
- How to run/test: in .worktrees/agent_b — targeted node --import tsx --test tests/delegate-tool.test.ts plus bc-* suites touching elision; full npm test vs 22 known container baseline (2416 tests at MCP-KEEP closeout). Typecheck CI-authoritative (no local tsc).
- Known failures: none new (22 container-baseline fails only).
- Needs the user: nothing new. Standing: merges deploy nothing, owner redeploys by hand; prod 8787/8790 untouched; DOC-SIZES archive debt stands (unchecked PLAN item, not bundled).

## agent_b (2026-12-24) — MCP-KEEP CLOSED (PR #656 merged 4a3f5e30c6b725e68d795e4ec1d7ee921cb00637, pinned c5c9f142199b652d830e0c71dc5268ab361b67f6, CI green; closeout in this PR)

- Current task: CACHE card MCP-KEEP (docs/agents/cards/CACHE.md lines 33-38; bug docs/bugs/mcp-restart-hides-tools.md, severity low). Build per card: mcp.ts stopOne(name, keepTools) skips the uninstall during a restart (startOne/startBuiltin pass true); uninstall live.extension in the catch blocks so a failed restart still removes the tools. Test-first in tests/mcp-restart.test.ts (startGate helper).
- In flight: none — reviewer APPROVE-WITH-NOTES recorded first in NOTES, lead fixes applied (recovery test for LOW-2, bug Resolution with measured gate counts); full gate 2416=2358/22/36 exact baseline. Merged at pinned c5c9f14, CI green; closeout in this PR ticks PLAN and the bug Fixed-in. Next: release claim f016cc1 line, then claim ANSWER-CAP (NOTE-MARKER any order after; RULES-RESTART last).
- How to run/test: in .worktrees/agent_b — targeted node --import tsx --test tests/mcp-restart.test.ts tests/mcp-http.test.ts tests/mcp-ws.test.ts tests/portal-mcp.test.ts; full npm test vs 22 known container baseline (2411 tests at CHILD-SETTINGS closeout). Typecheck CI-authoritative (no local tsc).
- Known failures: none new (22 container-baseline fails only; several baseline fails are MCP/runner env tests).
- Needs the user: nothing new. Standing: merges deploy nothing, owner redeploys by hand; prod 8787/8790 untouched; DOC-SIZES archive debt stands (unchecked PLAN item, not bundled).

## agent_b (2026-12-24) — CHILD-SETTINGS CLOSED (PR #654 merged e19345e0614a7c594b7874d97e04feec2befcec2, pinned 4e7a9e9377932922649245474209cc6b279cdec2, CI green; closeout in this PR)

- Current task: CACHE card CHILD-SETTINGS (docs/agents/cards/CACHE.md lines 13-22; bug docs/bugs/settings-save-rewrites-subagents.md, severity high). Build per card: applyChat treats taskOwned/subagentParents chats as subagents (parent-id switch lookups, child:true), applySettings child branch re-applies only extensions selection + cwd, export selectionForChild. Test-first in new tests/child-settings.test.ts.
- In flight: none — researcher logged in NOTES, reviewer APPROVE-WITH-NOTES recorded first in NOTES, lead fixes applied (budget-record parent fallback MEDIUM, cwd-undefined test, bug Resolution); full gate 2411=2353/22/36 exact baseline. Merged at pinned 4e7a9e9, CI green; closeout in this PR ticks PLAN and the bug Fixed-in. Next: release claim 84cd2c3 line, then claim MCP-KEEP (ANSWER-CAP/NOTE-MARKER any order after; RULES-RESTART last, its CHILD-SETTINGS dependency now merged).
- How to run/test: in .worktrees/agent_b — targeted node --import tsx --test tests/child-settings.test.ts tests/delegate-tool.test.ts tests/delegate-budget.test.ts tests/delegate-settings.test.ts tests/harness-settings.test.ts tests/ws-handler-replies.test.ts; full npm test vs 22 known container baseline (2401 tests at CACHE-LOG closeout). Typecheck CI-authoritative (no local tsc).
- Known failures: none new (22 container-baseline fails only).
- Needs the user: nothing new. Standing: merges deploy nothing, owner redeploys by hand; prod 8787/8790 untouched; DOC-SIZES archive debt stands (unchecked PLAN item, not bundled).
