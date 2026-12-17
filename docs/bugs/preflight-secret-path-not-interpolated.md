# Bug: Full preflight always fails on the real compose file (secret paths not interpolated)

- **Status: fixed
- **Reported:** 2026-12-17 by agent_a (whole-codebase bug hunt BH3)
- **Severity:** medium — the documented pre-`up` safety check fail-closes on every correct install, training operators to bypass it
- **Area:** `scripts/preflight.sh`, `compose.yaml` secrets block, `tests/preflight.test.ts`

## Symptom

`scripts/preflight.sh` (full mode) extracts each secret's `file:` value from `compose.yaml` literally and tests it as a path. The real compose file declares `file: ${PDW_SECRETS_DIR:-./secrets}/app_token` etc., so the literal `${...}` path never exists and every secret reports "does not exist" even when present, mode 600, correct owner. `--manifest-only` passes; the full check is unusable on the shipped layout.

## Evidence

- `scripts/preflight.sh:19-24` extracts the literal value; `:77-79` fails when it does not exist.
- `compose.yaml:193-201` declares all five secrets with `${PDW_SECRETS_DIR:-./secrets}/...`.
- `tests/preflight.test.ts:35` fixture uses a literal `./secrets/app_token` path, masking the bug.

## Cause / open suspects

The script assumes literal paths; compose-style variable interpolation (`${VAR:-default}`) was never expanded.

## Verification plan

Fixture test with `${PDW_SECRETS_DIR:-./secrets}/...` declarations: default resolves to `./secrets/...`, an env/`PDW_SECRETS_DIR` override resolves to that dir, `.env` values are honoured like compose (shell env wins), and a genuinely missing secret still FAILs. Fix: expand `${VAR}`, `${VAR:-default}`, `$VAR` in the extracted path inside `preflight.sh` (no eval).

## Resolution

Fixed: preflight.sh now expands compose-style interpolation in declared secret file paths (${VAR}, ${VAR:-default}, $VAR) with no eval. Values come from the shell environment first, then .env (last assignment), mirroring compose. Failure/ok messages show the resolved path. Tests: tests/preflight.test.ts interpolation cases (default resolution, missing-at-default still fails, .env override, shell wins over .env) — 13 pass locally; the one local failure (manifest process-substitution loop) is environmental in this sandbox (/proc absent, /dev/fd unusable) and passes under the authoritative Docker gate.
