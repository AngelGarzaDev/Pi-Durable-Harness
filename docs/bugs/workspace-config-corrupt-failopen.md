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
