# STATE

## Current (agent_b, branch agent/b-rea-allowlist)
- RL1 done locally 2026-12-08: REA MCP allowlist pruned 16→14 (`analyze`/`capabilities` are CLI-only, not advertised by `rea mcp` tools/list; verified live, intersection now 14/14). Includes the unmerged agent/b-rea-docs commit (PR #140 merge record).
- Verify: `npm run typecheck` clean; `npm test` 691 tests, 688 pass, 0 fail, 3 skipped. No model call.
- REA Phases 1-2 merged as PR #140 (ba29056); dev deploy pi-durable-web-dev-verify verified 2026-12-08 (rea-agents 7.0.0 in dev runner). Harness + prod untouched.

## Next step
- Push agent/b-rea-allowlist, open PR, merge per WORKFLOW.md, record PR/merge SHA in NOTES.md. Then REA work is done; no redeploy needed for this allowlist-only change (dev runner already runs the same 14 effective tools).

## How to run / test
- `npm run typecheck && npm test`.

## Known / needs user
- REA retained Evidence dies with runner process; runner image +229MB. Dev stack is test only, not prod.
