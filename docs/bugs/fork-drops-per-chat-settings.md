# Bug?: Forking a chat copies instructions and model but silently drops other per-chat settings

- **Status:** fixed
- **Fixed in:** agent/a-fork-perchat-settings (lead decision: fork = branch of same chat, copy all per-chat config like instructions/model)
- **Reported:** 2026-12-17 by agent_a (whole-codebase bug hunt BH1-narrow2 candidate C8)
- **Severity:** low — a branch may lose the parent's per-chat toggles and fall back to global defaults
- **Area:** chat fork (`src/ws/handlers-chat.ts`)

## Symptom

The fork handler copies `chatInstructions` and `chatModels` to the forked chat, but other per-chat settings (answer reviews, thinking level, billion-context, delegate settings, keep-going cap) have no references in the handler, so a branch silently loses the parent's per-chat toggles.

## Evidence

- `src/ws/handlers-chat.ts:111-118` (BH1-narrow2 reading): fork copies instructions + model only; no reviews/thinking/billionContext/delegates/keepGoing references in the file.

## Open question (superseded by the Resolution below)

Was dropping per-chat toggles on fork intended (fresh branch, global defaults) or an omission? Confidence that the code omits them: high. Confidence that it is unintended: low — needs a product-intent decision before any fix. Tracked as a PLAN item by agent_a; do not "fix" blindly.

## Resolution

Fixed on agent/a-fork-perchat-settings. The fork handler now copies, beside the pre-existing instructions/model/folder copies, every other per-chat configuration row via `ChatStateStore.copyForkSettings` (src/chats/chat-state.ts), called in src/ws/handlers-chat.ts before `applyChat(fork)`:

- Copied raw (presence-preserving, cloned via the backend): `reviews`, `thinking`, `keepGoing`, `billionContext` (whole config incl. protection fields), `delegates`, and `codemodeNarrowed` when set (a fork may carry the parent's narrowed toolset; a spurious marker at fork creation is harmless as applyChat runs before any tool_search-loaded tools exist on the fork).
- Deliberately not copied: `explicitStops` (transient marker for the parent's run; delegate-child precedent copies only the narrowed marker), schedules (would double-fire), hidden/subagentParent/voiceChat/activity identity state, and folder-keyed config (the fork shares the parent's folder).

A parent with no row writes no row on the fork, so global/folder fallbacks still apply; the copy is fail-open (logged) because the fork already exists by copy time. Tests: tests/fork-perchat-settings.test.ts (raw copy, no aliasing, no spurious writes, fail-open, handleFork ordering before applyChat).
