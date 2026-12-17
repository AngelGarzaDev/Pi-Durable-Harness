# Bug: Corrupt mcp.json makes add/remove server throw instead of returning an error

- **Status:** fixed 2026-12-17 (guarded shared readServers in src/integrations/mcp-config.ts; regression test tests/mcp-config.test.ts)
- **Reported:** 2026-12-17 by agent_a (whole-codebase bug hunt BH2)
- **Severity:** low — Settings MCP add/remove fails with an unhandled throw; no change recorded and no useful message shown
- **Area:** MCP config store (`src/integrations/mcp-config.ts`), manager (`src/integrations/mcp.ts`), WS handler (`src/ws/handlers-secrets.ts`)

## Symptom

If `mcp.json` is not valid JSON (e.g. hand-truncated), adding or removing an MCP server throws a raw `SyntaxError` out of the config helpers instead of returning the error string the callers are built around. The WS handler has no try/catch, so the failure surfaces as a generic router error and `onChange` never fires.

## Evidence

- `src/integrations/mcp-config.ts:59,66`: unguarded `JSON.parse` in `addServer`/`removeServer` — contrast the guarded `readMcpConfig` at `:32-35`, which returns an `errors[]` entry.
- Callers expect `string | undefined`: `src/integrations/mcp.ts:115,126` (`add`/`remove` return the helper's error string).
- `src/ws/handlers-secrets.ts:147-165` (`handleMcpChange`) has no try/catch around those calls.
- `tests/mcp-config.test.ts` covers corrupt-file reading but has no corrupt-file add/remove case.

## Cause / open suspects

The write-side helpers re-parse the file without the guard the read side already has.

## Verification plan

Tests: with a truncated `mcp.json`, `addServer`/`removeServer` return a "not valid JSON" error string and leave the file untouched. Fix: shared guarded read in `addServer`/`removeServer` returning the same message shape as `readMcpConfig`.

## Resolution

2026-12-17 (agent_a): `addServer`/`removeServer` now go through the same guarded `readServers` helper as `readMcpConfig` and return its error string on corrupt/wrong-shape JSON, leaving the file untouched. Regression test added in `tests/mcp-config.test.ts`; targeted run 8/8 pass.
