# Codemode chats cannot fold context (unconfirmed)

- Status: open, unconfirmed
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

## Related

- PLAN item CODEMODE-FOLD — `docs/agents/cards/CODEMODE-FOLD.md`
  (confirming test first; build per-chat funnel only if red).
