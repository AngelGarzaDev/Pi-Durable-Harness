# Bug: Corrupt workspace-config.json silently fails open (all MCP re-enabled) and is overwritten on next save

- **Status:** fixed
- **Fixed in:** agent/a-bug-hunt-2026-12-17
- **Reported:** 2026-12-17 by agent_a (whole-codebase bug hunt BH1b)
- **Severity:** medium — a corrupt file quietly re-enables every MCP server (including `ssh-<host>`
  remotes) for every folder, and the next folder-settings save permanently discards all folder configs
- **Area:** workspace configs (`src/folders/workspace-config.ts`), `loadWorkspaceConfigs`

## Symptom

`loadWorkspaceConfigs` caught every error (and non-object files) and silently returned `{}` with
no log. `{}` means every folder falls back to global defaults: `mcpDisabledFor(undefined, names)`
returns `[]`, so MCP servers the folder had switched off — including the `ssh-<host>` remote —
come back on. Worse, folder handlers re-save the whole in-memory map
(`saveWorkspaceConfigs`), so the first settings save after a corrupt load overwrote the file and
permanently lost every folder's config.

## Evidence

- `src/folders/workspace-config.ts:82-96` (before fix): `catch { /* Nothing saved yet. */ } return {};`
  for parse errors and non-object files alike — indistinguishable from "no file yet", unlogged.
- `mcpDisabledFor(cfg, names)` returns `[]` when `cfg` is undefined (`workspace-config.ts:45`).
- Loaded once at bootstrap (`src/bootstrap.ts:144`); handlers re-save the whole map
  (`src/ws/handlers-folders.ts`).

## Fix

Loads now go through `readJsonObjectFile` (`src/lib/json-file.ts`): corrupt/non-object files log
once per path (never contents), keep a `<path>.bak-corrupt` copy, and return `{}`. Entry-level
cleaning (`cleanConfig`) is unchanged. A later save therefore cannot destroy the unreadable
original — recovery is a manual restore from the `.bak-corrupt` copy. Regression tests in
`tests/corrupt-json-stores.test.ts`.

## Resolution (reviewer follow-up, 2026-12-17)

The `{}` fallback above still failed open for MCP: `mcpDisabledFor(undefined)` is `[]`, so a
corrupt file quietly re-enabled every MCP server (including `ssh-<host>`) even though the load
was loud and backed up. `loadWorkspaceConfigs` now fails closed on a corrupt/non-object file:
every folder resolves to `{ enabledMcp: [] }` (all MCP off), and `saveWorkspaceConfigs` throws
while the file is corrupt so no save can silently discard it. Startup saves that must not die
(folder migration, the legacy push-allow migration) catch and log the refusal; the legacy
allowances file is only cleared after a successful save. Recovery remains a manual repair of
`workspace-config.json` (the `.bak-corrupt` copy is preserved); after repair, loads and saves
work normally. Regression tests updated in `tests/corrupt-json-stores.test.ts`.
