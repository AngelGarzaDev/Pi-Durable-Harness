# Codemode chats cannot fold context (resolved)

- Status: resolved/fixed (PR #590, merge `65184cc72d0c1401d42f7af14b9641e31fb7583f`)
- Reported: 2026-12-16 by owner (main #424 item K; rechecked 2026-12-22
  at `c75e52e`)
- Severity: high if confirmed
- Area: `src/agent/harness.ts` + `src/extensions/billion-context/`

## Symptom (expected, unconfirmed)

In a codemode-on chat the model is offered only the funnel tools
(`codemode`, `ask_user`, `github_push`, `delegate`, `delegate_continue`,
`delegate_wait`, `delegate_cancel` — `codemodeFunnelNames` in
`src/agent/harness.ts`). The six billion-context tools are not in the
funnel and none of their registrations sets `callers`, so if the
installed default is model-only they are also absent from the codemode
script catalog (`tools.*`). The billion-context nudge still asks the
model to call `compress`, compaction is off while folding is on
(`compaction.enabled = billionContext === false`), so the context grows
to the provider limit and the emergency valve is the only shrink path.

Live evidence is inconclusive: `docs/bugs/harness-tool-choice-stop.md`
records a tier-2 fold succeeding in an agent_b chat whose folder
codemode setting is unknown.

## Resolution

Confirmed and fixed in PR #590 (merge
`65184cc72d0c1401d42f7af14b9641e31fb7583f`, pinned head
`0249356226e46e2ec05525380d9f32da45905d8b`, CI test+compose-config success;
claim released `b08048f`). The confirming test went red first: codemode-on +
folding-on offered only the funnel seven (`codemode`, `ask_user`,
`github_push`, `delegate`, `delegate_continue`, `delegate_wait`,
`delegate_cancel`), so the six billion-context tools were not offered
directly. The script leg already worked pre-fix — the BC tools set no
`callers`, and pi-durable `callableBy` treats undefined as callable by both
`model` and `tools` (agent.js:247-252) — refuting the model-only-default
hypothesis above; direct offering was the gap. Fix: `openHarness` resolves
a per-chat `billionContextFunnel` (snapshot by
`BILLION_CONTEXT_FUNNEL_NAMES`), `server.ts` passes it through, and
`applySettings` appends it deduped by name to the effective funnel only
when codemode-on and `billionContext !== false` (left out when folding is
off); the guarded `modelTools: null` restore and
`compaction.enabled = billionContext === false` are untouched. Tests
(xi)/(xii) in `tests/codemode.test.ts`: all six offered directly and a
direct `compress` folds ("harvested ~", one `bc.fold`); BC-off offers
none; codemode-off unchanged. Gates at merge: codemode 12/12,
codemode-narrowed 7/7, harness-settings 2/2; full suite 2304 = 2246 pass /
22 fail / 36 skipped (exact container baseline).

## Related

- PLAN item CODEMODE-FOLD — `docs/agents/cards/CODEMODE-FOLD.md`
  (confirming test first; build per-chat funnel only if red).
