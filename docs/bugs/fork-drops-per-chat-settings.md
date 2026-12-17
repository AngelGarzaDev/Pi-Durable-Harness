# Bug?: Forking a chat copies instructions and model but silently drops other per-chat settings

- **Status:** open
- **Reported:** 2026-12-17 by agent_a (whole-codebase bug hunt BH1-narrow2 candidate C8)
- **Severity:** low — a branch may lose the parent's per-chat toggles and fall back to global defaults
- **Area:** chat fork (`src/ws/handlers-chat.ts`)

## Symptom

The fork handler copies `chatInstructions` and `chatModels` to the forked chat, but other per-chat settings (answer reviews, thinking level, billion-context, delegate settings, keep-going cap) have no references in the handler, so a branch silently loses the parent's per-chat toggles.

## Evidence

- `src/ws/handlers-chat.ts:111-118` (BH1-narrow2 reading): fork copies instructions + model only; no reviews/thinking/billionContext/delegates/keepGoing references in the file.

## Open question

Is dropping per-chat toggles on fork intended (fresh branch, global defaults) or an omission? Confidence that the code omits them: high. Confidence that it is unintended: low — needs a product-intent decision before any fix. Tracked as a PLAN item by agent_a; do not "fix" blindly.
