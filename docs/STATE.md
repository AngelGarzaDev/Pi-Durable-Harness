# STATE

## Current (agent_b, branch agent/b-rea-allowlist-record)
- RL1 merged: PR #142, merge commit e0d89d9 (head d85bfae). REA MCP allowlist is now 14 tools; `analyze`/`capabilities` dropped (CLI-only, not in `rea mcp` tools/list).
- Verify at merge: `npm run typecheck` clean; `npm test` 691 tests, 688 pass, 0 fail, 3 skipped. No model call, no redeploy needed.
- REA Phases 1-2 merged as PR #140 (ba29056); dev deploy pi-durable-web-dev-verify verified 2026-12-08. Harness + prod untouched.

## Next step
- This docs record: push agent/b-rea-allowlist-record, PR + merge per WORKFLOW.md. Then REA work is done.

## How to run / test
- `npm run typecheck && npm test`.

## Known / needs user
- REA retained Evidence dies with runner process; runner image +229MB. Dev stack is test only, not prod.
