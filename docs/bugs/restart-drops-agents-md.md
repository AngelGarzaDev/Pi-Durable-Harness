# Bug: A restart drops AGENTS.md from a chat on the first settings re-apply

- **Status:** fixed 2026-12-24 — merged in PR #663 (merge 29515c2d8ed0fb406e1a5a2aab9d94d2f59a5ab1, pinned head e1e149643ed7d1de52e3c8d04564e91c3e7e0614; CI test+compose-config success). Verified by tests/folder-rules.test.ts (10 new tests), targeted suites 51/51, and full npm test 2440 = 2382 pass / 22 fail / 36 skipped exact baseline.
- **Reported:** 2026-12-24 by agent_b (CACHE card RULES-RESTART checked at main 69ab368e on 2026-12-23, docs/agents/cards/CACHE.md)
- **Severity:** medium — after a restart, the first settings save or MCP reconnect in an unread folder rewrites working chats without their AGENTS.md rules until the next typed message; behavior silently wrong, no data loss.
- **Area:** src/folders/folder-rules.ts (FolderRules); src/server.ts (effectiveInstructions, applyChat, applyToAll/applyFolder, startup applyChat(root)); src/agent/harness.ts (applySettings, openHarness resume)
- **Fixed in:** PR #663 (merge 29515c2d8ed0fb406e1a5a2aab9d94d2f59a5ab1)

## Symptom

effectiveInstructions reads folderRules.get(folder) from memory, which is empty after a start. Only a typed message, the voice path and the folder handlers call refresh. Two paths apply settings before that:

(a) applyToAll: a settings save or MCP reconnect after a restart rewrites every chat in a folder that has not been read yet, including chats whose agent is still working. Card test result: AGENTS RULES + location became just the location.

(b) The main chat at startup: server.ts awaits applyChat(root, root.id), which applied with empty rules. The rules came back with the next typed message, so a working chat ran without them until then and its prompt start changed twice.

Scheduled prompts do not refresh either (unchanged by this fix; ensure in applyChat covers re-applies, not submits).

Related startup window (card step 3): openHarness ran a bare no-options applySettings(root, ...) and then harness.resume() before server.ts applied the real root setup, so a resumed root run could prepare its first request under generic instructions with browser/codemode stubbed off.

## Evidence

Card check at main 69ab368e (above). Researcher map (background delegate, child chat 252931, recorded in docs/agents/NOTES.md): installed scheduler prepare phase resolves the current committed AgentDoc and freezes it into pi.system, and mid-request resumes re-prepare, so the first post-resume request uses whatever doc is stored at that moment — exactly the bare-apply window. The bare apply payload pin in tests/folder-rules.test.ts proves by construction that the no-options apply carries only generic instructions (base prompt + spoken rule).

## Cause

FolderRules is in-memory and empty after a start; applyChat read it via effectiveInstructions without ensuring the folder had been read, and applySettings always overwrote instructions with no keep-stored option. Separately, resume() inside openHarness scheduled unfinished runs against the bare-apply doc before server applyChat(root) could repair it.

## Fix

- FolderRules.ensure(folder): folders read or set since start are remembered (known set; set() and successful refresh mark known, a deleted file stays known-empty, renameFolder re-keys it). ensure returns true when known without reading, otherwise refreshes once and returns false only on a runner error (folder stays unknown, next ensure retries; cached rules kept per refresh semantics).
- applyChat (non-subagents only): ensure(folder) before applying; on failure pass keepInstructions: true so applySettings leaves the instructions field out of configure (stored instructions untouched) while model, thinking, compaction, maxTurns, extensions, cwd, modelTools and contextLimits still apply. Subagents are untouched (CHILD-SETTINGS branch already preserves spawn instructions).
- Step 3: harness.resume() moved from openHarness to server.ts immediately after await applyChat(root, root.id); stale startup comments in bootstrap.ts and the server prune justification updated. No startup-order pin references resume placement, and all pin suites stay green.

## Verification

- tests/folder-rules.test.ts (10 new tests): ensure reads an unknown folder once (found and missing-known-empty), set() marks known without a read and applies at once, runner failure returns false and retries next ensure, deleted file clears rules and stays known, renaming an unknown folder onto a known name clears the stale target so ensure re-reads the moved file, concurrent ensures share one read; applySettings with keepInstructions omits instructions while maxTurns/model still apply; server applyChat wiring pin (ensure, !isChild gate, keepInstructions); step-3 source-order pin (no resume in openHarness, resume after applyChat(root) in server.ts); step-3 bare-apply payload pin (generic instructions only).
- Targeted: folder-rules + bootstrap + bugs-2026-12-11 + harness-settings = 51/51 pass, exit 0.
- Full npm test: 2440 tests = 2382 pass / 22 fail / 36 skipped — exactly the known container baseline, no new failures.
- Step-3 limit recorded: a true behavioural openHarness test (unfinished run, reopen, observe first payload) is not feasible as-is (no faux-provider seam in openHarness; direct-Harness mid-flight reopen deadlocked previously in codemode.test.ts). The source-order + payload pins prove the hazard by construction against installed scheduler code; they cannot prove a provider request was actually sent.

## Resolution

- 2026-12-24 — merged in PR #663 (merge 29515c2d8ed0fb406e1a5a2aab9d94d2f59a5ab1, pinned head e1e149643ed7d1de52e3c8d04564e91c3e7e0614, CI test+compose-config success; merge and pinned head verified ancestors of origin/main). Independent reviewer verdict APPROVE-WITH-NOTES (recorded first in docs/agents/NOTES.md, 2026-12-24). Lead fixes: renameFolder clears stale target entries (unknown/known-empty source), ensure in-flight dedup (one read per folder per start under concurrency), stale bootstrap resume comments updated, duplicate SPOKEN_RULE test import removed, Cause typo capitalised. Remaining LOWs accepted as recorded in NOTES (legacy-write known marking deferred persistence only; keepInstructions collateral on brand-new chats is the card trade; prune/resume window pre-existing class narrowed). Full gate 2440 = 2382/22/36 exact baseline.
