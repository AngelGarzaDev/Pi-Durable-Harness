# Card CODEMODE-FOLD — codemode chats can call the billion-context tools

- Depends on: nothing.
- Bug file: `docs/bugs/codemode-chats-cannot-fold.md`.

Why now: since CODEMODE-DEFAULT (PR #559) codemode is on in every folder
unless the folder sets `codemode: false` (`codemodeOnFor`,
`src/folders/workspace-config.ts`), and billion-context folding is likewise
on by default. If this bug is real, most chats cannot shrink their context
after the #559 deploy.

## Needs (checked on main `c75e52e`, 2026-12-22)

- `src/agent/harness.ts` funnel (`codemodeFunnelNames`, ~L240): `codemode`,
  `ask_user`, `github_push`, `delegate`, `delegate_continue`,
  `delegate_wait`, `delegate_cancel` — resolved from
  `registry.snapshot()`. A codemode-on chat is offered only these directly
  (`modelTools: codemodeFunnel` via `applySettings`); every other tool is
  reachable from a codemode script only if its registration `callers`
  includes `"tools"`.
- `src/agent/harness.ts` `applySettings` (~L304):
  `compaction.enabled = (billionContext === false)` — compaction is off
  while folding is on, so the funnel is the only path.
- `src/extensions/billion-context/extension.ts` registers six tools
  (`compress` via `makeCompressTool`, `decompress`, `acp_status`,
  `acp_rule`, `search_context`, `acp_retrieve`); none sets `callers`.
  Names: `COMPRESS_TOOL_NAME` / `DECOMPRESS_TOOL_NAME` /
  `ACP_STATUS_TOOL_NAME` / `ACP_RULE_TOOL_NAME` (`tools.ts`),
  `SEARCH_TOOL_NAME` / `RETRIEVE_TOOL_NAME` (`search.ts`).
- `src/integrations/mcp.ts` sets `callers: ["model", "tools"]` explicitly
  (L284, L474), suggesting the default is model-only. Confirm the default
  in the installed `@earendil-works/pi-durable` 1.10.0 (PR #564) before
  building.
- Live evidence inconclusive: `docs/bugs/harness-tool-choice-stop.md`
  records a tier-2 fold succeeding in an agent_b chat whose folder
  codemode setting is unknown.

Owns: `src/agent/harness.ts` (funnel + applyChat/applySettings lines
only); `tests/codemode.test.ts` (+ `tests/harness-settings.test.ts` pin
if needed).

## Build

1. FIRST a confirming test: in a codemode-on + billion-context-on chat,
   assert `compress` and the other five BC tools are offered directly, or
   callable as `tools.compress(...)` from a codemode script. If it already
   works: record the evidence in NOTES, close the bug file not-a-bug with
   a Resolution, tick this card, stop.
2. Else: build the funnel per chat in the apply path — billion-context
   on: append the six BC registrations (by `*_TOOL_NAME` constants) to
   the funnel used as `modelTools`; billion-context off (stubbed): leave
   them out. Keep the guarded restore exactly (`modelTools` null only
   after narrowing). Do not change compaction configuration.

## Acceptance

- Codemode on + BC on: all six BC tools offered directly; `compress`
  folds a fixture transcript.
- Codemode on + BC off: none of the six offered; compaction enabled.
- Codemode off: unchanged (no `modelTools` unless previously narrowed;
  restore still null).
- Targeted suites (`codemode`, `codemode-narrowed`, `harness-settings`)
  green; full `npm run typecheck && npm test` vs the 22 known container
  fails, no new failures.
- Independent reviewer on the diff; pinned-head CI (test +
  compose-config) green before merge.
- Closeout releases this card's CLAIMS line.
