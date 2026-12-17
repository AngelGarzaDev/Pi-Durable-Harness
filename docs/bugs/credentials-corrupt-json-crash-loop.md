# Bug: Corrupt credentials.json crashes startup (crash loop) and malformed entries break list()

- **Status:** fixed
- **Fixed in:** agent/a-bug-hunt-2026-12-17
- **Reported:** 2026-12-17 by agent_a (whole-codebase bug hunt BH1b)
- **Severity:** high — the app fails to start at all until the file is hand-fixed
- **Area:** credential store (`src/secrets/credentials.ts`), `FileCredentialStore` constructor

## Symptom

`FileCredentialStore` parsed `credentials.json` with an unguarded `JSON.parse` and blindly
`Object.entries(raw)` into the map. The harness builds this store on every boot
(`src/agent/harness.ts`), so a truncated/corrupt file (crash mid-write in an older version,
disk error) threw during startup and the app crash-looped. A well-formed file with a `null`
or malformed entry loaded fine but then threw in `list()` on `c.type`.

## Evidence

- `src/secrets/credentials.ts` (before fix): constructor `JSON.parse(readFileSync(...))` with no
  try/catch and no shape check; `list()` maps `c.type` unguarded.
- Precedent already in the repo: `voice-chats.ts` and `api-keys.ts` guard + log + start empty;
  `secret-store.ts` did the same for SyntaxError (BUG-14).

## Fix

Constructor now uses `readJsonFile`: SyntaxError or a non-object top level starts an empty
store, logs, and keeps a `<path>.bak-corrupt` copy (`backupCorruptOnce` in
`src/lib/json-file.ts`); malformed entries (not an object with a string `type`) are dropped
and logged by name. Non-SyntaxError IO errors still throw. Regression tests in
`tests/corrupt-json-stores.test.ts`.
