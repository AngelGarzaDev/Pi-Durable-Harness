# Bug: Unhandled fetch rejection at sign-in leaves "Signing in…" stuck forever

- **Status:** fixed
- **Fixed in:** agent/a-bug-hunt-2026-12-17
- **Reported:** 2026-12-17 by agent_a (whole-codebase bug hunt BH4)
- **Severity:** low — offline/server-down at login wedges the form until reload; token stays in the field
- **Area:** login page (`public/login.js`)

## Symptom

The async submit handler sets "Signing in…", awaits `fetch("/login", ...)`, and only then clears the token field andsettles the message. With no try/catch, a rejected fetch (server down, offline, TLS failure) escapes as an unhandled rejection: the message stays "Signing in…" forever and the token remains in the field. Only a manual reload recovers.

## Evidence

- `public/login.js:7-9`: message set, `await fetch(...)` unguarded, token clearing after the await.
- No login tests exist (`grep -rln "login.js" tests/` = 0).

## Cause / open suspects

The network await was written assuming fetch always resolves (HTTP errors do; transport errors reject).

## Verification plan

Source-pin test: the submit handler wraps the fetch in try/catch, sets an error message and clears the token on rejection, matching the HTTP-failure paths.

## Resolution

Fixed on `agent/a-bug-hunt-2026-12-17`: `public/login.js` wraps the fetch in try/catch; a rejection clears the token and shows "Sign-in failed. Could not reach the server — check the connection and try again." Source-pinned in `tests/storage-parse.test.ts`.
