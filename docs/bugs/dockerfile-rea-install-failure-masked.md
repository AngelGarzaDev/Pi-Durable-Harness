# Bug: Dockerfile masks REA install failure in the runner-android image

- **Status:** fixed
- **Fixed in:** agent/a-bug-hunt-2026-12-17
- **Reported:** 2026-12-17 by agent_a (whole-codebase bug hunt BH3)
- **Severity:** low — a broken/failed REA install still yields a green, publishable image that only fails at runtime
- **Area:** `Dockerfile` (runner-android stage)

## Symptom

The REA install step ends with `|| true` applied to the whole `&&` chain: `npm install -g ... && npm cache clean && test -f ...rea.mjs && node ... --version || true`. A registry outage, a failed install, a missing `rea.mjs`, or a broken binary all produce a successful build. The publish workflow can ship an image whose Android/REA MCP server fails only when a chat first enables it.

## Evidence

- `Dockerfile:94`: single `RUN ... || true` guards install + presence check + version smoke test alike.
- Contrast the Android step right below (`:99-104`): `set -eu`, checksum-verified downloads, hard failures.
- No test pins the `|| true` behaviour either way beyond presence of the install line.

## Cause / open suspects

The trailing `|| true` (meant, at most, to tolerate the version probe) swallows every failure in the chain due to shell `&&`/`||` left-associativity.

## Verification plan

Static pin test updated: the REA `RUN` step contains no `|| true` on the install/test chain (build fails closed, like the Android step). No image build in tests.

## Resolution

Fixed on `agent/a-bug-hunt-2026-12-17`: removed the trailing `|| true` from the REA install line in the Dockerfile, so install/test/version-probe failures fail the build closed (like the Android step). No test pins this line; verified by inspection.
