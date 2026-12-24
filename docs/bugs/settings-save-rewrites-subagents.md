# Bug: A settings save rewrites a running subagent role

- **Status:** fixed 2026-12-24 — merged in PR #654 (merge e19345e0614a7c594b7874d97e04feec2befcec2, pinned head 4e7a9e9377932922649245474209cc6b279cdec2; CI test+compose-config success). Verified by tests/child-settings.test.ts (10 tests), the acceptance bundle 99/99, and the full suite 2411 = 2353/22/36 exact baseline.
- **Reported:** 2026-12-24 by agent_b (CACHE card CHILD-SETTINGS checked at main 69ab368e on 2026-12-23, docs/agents/cards/CACHE.md)
- **Severity:** high — any settings save silently rewrites a running subagent: role prompt replaced, turn cap raised, delegate tool restored and budget reminders lost, prompt cache invalidated.
- **Area:** src/server.ts (applyChat, applyToAll, applyFolder); src/agent/harness.ts (applySettings); src/extensions/delegate/tool.ts (selectionForChild)
- **Fixed in:** PR #654 (merge e19345e0614a7c594b7874d97e04feec2befcec2)

## Symptom

Saving any setting (global settings, an MCP server added/removed/reconnected, an SSH host change, an AGENTS.md or folder-settings save, a folder rename) rewrites every open chat through applyChat, subagent chats included. A running subagent loses the role it was spawned with:

- its instructions (the delegate role prompt) became AGENTS.md plus the standard text,
- maxTurns went from the role spec value (50) to the settings default (200),
- its extension removals went from browser, delegate, keep-going to delegate-budget, browser — so the subagent could spawn subagents again and lost its budget reminders,
- its prompt start changed, so its prompt cache was lost.

## Evidence

Harness test at main 69ab368e (stand-ins for the pi packages, per the card check): a spawn-shaped configure (selectionForChild over the parent selection, role-prompt instructions, role maxTurns) followed by a settings re-apply produced exactly the four changes above.

## Cause

applyToAll (src/server.ts) and applyFolder call applyChat on subagent chats too: allConversations() returns them and registerChildFolder puts them in chatFolders. applyChat then calls applySettings with top-level semantics, which overwrites the spawn-time configure in src/extensions/delegate/tool.ts (foreground and background spawn both set extensions via selectionForChild, instructions to the role prompt, and maxTurns to the role spec).

Skipping subagents in the two loops is not a fix: applyFolder is also how a running subagent follows a folder rename (its cwd) and loses an MCP server or browser that was just switched off.

## Fix

- applyChat (src/server.ts): a chat is a subagent when conversationIndex taskOwned is true or subagentParents has an entry. Per-chat switches (voice, keep-going, billion-context, delegates) are then looked up by the parent chat id, falling back to its own id. applySettings receives child: true.
- applySettings (src/agent/harness.ts): with child set, it builds the remove list exactly as for a top-level chat, then configures only the extension selection re-derived through selectionForChild plus cwd, and returns. Instructions, model, thinking level, compaction, maxTurns, modelTools and contextLimits are untouched, and the branch runs before model validation so a changed or deleted global model cannot fail or rewrite the subagent.
- selectionForChild (src/extensions/delegate/tool.ts) is exported, unchanged otherwise.

Behavior change: a running or continued subagent keeps the model it started with when global settings change.

## Verification

- tests/child-settings.test.ts (new, 10 tests): child re-apply sends only extensions + cwd (contextLimits untouched, delegate-budget re-added, mcp/delegate/keep-going removed); unknown changed model does not throw; child selection equals the spawn selection for the same switches and switching an MCP server off adds only that server; folding-off parent gives the same result; noTools/browser-off removals; double re-apply idempotent; top-level payload unchanged; selectionForChild units; applyChat wiring pins.
- Card acceptance suites: delegate-tool, delegate-budget, delegate-settings, harness-settings, ws-handler-replies (plus child-settings) 99/99 pass; full npm test 2411 tests = 2353 pass / 22 fail / 36 skipped — exactly the known container baseline, no new failures.
- settingsFor/resolveSettings (src/folders/workspace-config.ts:175) returns the global settings plus a warning on an unknown model instead of throwing, so applyChat reaches the child branch even if the global model was deleted.

## Resolution

- 2026-12-24 — merged in PR #654 (merge e19345e0614a7c594b7874d97e04feec2befcec2, pinned head 4e7a9e9377932922649245474209cc6b279cdec2, CI test+compose-config success; merge and pinned head verified ancestors of origin/main). Independent reviewer verdict APPROVE-WITH-NOTES (recorded first in docs/agents/NOTES.md, 2026-12-24). Lead fixes for its in-scope findings: MEDIUM — applyChat parent fallback now prefers the delegate budget record parentId (delegates.budgetFor) when the subagentParents entry was pruned, so switch defaults cannot silently re-enable folding/delegates/tools; LOW — cwd-undefined child payload test added and this Resolution section. Remaining reviewer LOWs decided and recorded in NOTES: switch flip-on propagation is intended (remove list rebuilt from current switches); array-form spawn-selection widening is unreachable today (only {remove} object writes exist); a fork of a subagent is a top-level chat (pre-existing intended fork semantics); per-chat controls on opened subagent chats silently no-op — follow-up PLAN item (handlers out of this card scope).
