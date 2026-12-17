# Bug: Corrupt settings / secret-grants / secret-store entries silently discarded on next save

- **Status:** fixed
- **Fixed in:** agent/a-bug-hunt-2026-12-17
- **Reported:** 2026-12-17 by agent_a (whole-codebase bug hunt BH1b)
- **Severity:** medium — silent, unlogged data loss on the next routine save
- **Area:** `src/chats/settings.ts` (`readSettingsFile`), `src/secrets/secret-grants.ts`
  (`loadGrants`), `src/secrets/secret-store.ts` (`SecretStore` entries)

## Symptom

Three JSON stores shared the same pattern: a corrupt/non-object file loaded as `{}`, and the next
routine save spread that `{}` and rewrote the file — discarding everything that was in it, with
no log line to explain the loss.

- `settings.json`: `readSettingsFile` returned `{}` silently; `saveSettings`/`saveGitRemote`
  spread it, losing the other keys (`reviews`, `gitRemoteUrl`, …) in the same file.
- `secret-grants.json`: `loadGrants` returned `{}` silently (fail-closed for that read, which is
  right); the toggle path (load → `withGrant` → `saveGrants`, `src/ws/handlers-secrets.ts:85`)
  then overwrote the file with only the toggled folder, wiping every other folder's grants.
- `secrets.json`: corrupt JSON already logged and started empty (BUG-14), but the first `set()`
  overwrote the file with no copy kept; and malformed entries inside a v1 file were kept
  unvalidated — a `null` entry made `list()` throw on `s.updatedAt` while `has()` reported the
  secret present.

## Evidence

- `src/chats/settings.ts` `readSettingsFile` (before fix): silent `catch { return {}; }`.
- `src/secrets/secret-grants.ts` `loadGrants` (before fix): silent `catch { return {}; }`.
- `src/secrets/secret-store.ts` (before fix): `parsed.secrets` assigned unvalidated; `list()`
  maps `s.updatedAt` unguarded.

## Fix

All three now share the `src/lib/json-file.ts` policy: `readJsonObjectFile` logs once per path,
keeps a `<path>.bak-corrupt` copy (mode 600, never overwritten), and returns `{}`; the secret
store additionally drops malformed entries (logged by name, copy kept) so `list()`/`has()` stay
honest, while a well-formed file with an unknown version/format still throws. Grants still fail
closed. Regression tests in `tests/corrupt-json-stores.test.ts`.
