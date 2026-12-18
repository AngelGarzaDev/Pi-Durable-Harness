# Bug: Emergency context valve can elide a tool-call message, orphaning its result

- **Status:** fixed 2026-12-17 (hasToolCall exemption in emergencyTruncate, src/extensions/billion-context/nudge.ts; regression test tests/bc-search-nudge.test.ts)
- **Reported:** 2026-12-17 by agent_a (whole-codebase bug hunt BH2)
- **Severity:** high — deterministic provider rejection on every later request can brick a chat at its context limit
- **Area:** billion-context emergency truncation (`src/extensions/billion-context/nudge.ts`), `emergencyTruncate`

## Symptom

When a chat is at/over its context limit, the emergency valve may replace an old assistant message that carried tool calls with a plain-text placeholder. The following tool-result message then has no matching call, and strict providers reject the request (the codebase states this itself: `src/extensions/billion-context/turn-integrity.ts:21-23`, "every OpenAI-wire provider rejects a result whose call is gone"). Every subsequent request fails the same way, and the model cannot run `compress` to recover because its request never goes through.

## Evidence

- `nudge.ts:226` `emergencyTruncate`; candidate filter `:232` excludes only `acp_retrieve` results — no role or content-shape exclusion.
- `messageText` (`:175-185`) counts `toolCall` arguments (`:182`), so a mid-history assistant `write`/`bash` turn with >4,000 chars of arguments qualifies and, sorted by length (`:233`), is elided early.
- Replacement (`:240`) swaps all content blocks for one text placeholder, deleting the `toolCall` blocks and their ids.
- Call site `:268` in `billionContextHooks.beforeRequest`.
- `tests/bc-search-nudge.test.ts:198-230` covers only user and `acp_retrieve`-result messages — no tool-call case.

## Cause / open suspects

The candidate filter never distinguishes messages that carry provider pairing constraints (assistant tool-call blocks) from freely replaceable text/tool-result messages.

## Verification plan

Unit test: an oversized assistant message containing a `toolCall` block (followed by its `toolResult`) is never elided by `emergencyTruncate`, while an oversized plain-text message still is. Fix: exclude any message containing a `toolCall` block from candidates.

## Resolution

2026-12-17 (agent_a): `emergencyTruncate` candidates now exclude any message carrying a `toolCall` block (`hasToolCall`), so eliding can never orphan a paired tool result; plain-text and tool-result messages remain eligible. Regression test in `tests/bc-search-nudge.test.ts` (tool-call + paired result survive, next text candidate elides instead); targeted run 20/20 pass.
