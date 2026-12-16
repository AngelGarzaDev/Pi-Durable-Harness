# Updating (short form)

One way to update (Phase 6 of the simplification report): a person runs one short script
on the Docker host. There is no in-app update check, no release manifest, no digest-pinning
rewrite and no automatic timer — the systemd timer units (AU5) were REMOVED 2026-12-10 per
owner request and nothing polls anything any more. The app never applies updates itself and
holds no Docker socket; CI keeps signing the published images so the host script can verify
what it pulls.

## The pieces

- **CI publishing** (`.github/workflows/publish-images.yml`): on merges to `main` it
  publishes preview tags (`main`, `sha-<short7>`); on `vX.Y.Z` release tags it publishes
  `<X.Y.Z>`, `<X.Y>`, `stable` and `latest`. Every image (app, runner, runner-android,
  browser, egress) is stamped with its version/git SHA, attested (SBOM/provenance) and
  signed keylessly with cosign via GitHub OIDC, by digest.
- **One compose file** (`compose.yaml`): image names come from
  `${PDW_IMAGE_PREFIX:-pi-durable-web}/<service>:${PDW_TAG:-local}` with build sections kept
  for local builds. The channel is `PDW_TAG` (`stable`, `main`, a version, `local`), not a
  filename — `compose.registry.yaml`, `compose.main.yaml` and `compose.stable.yaml` are gone,
  as are the separate production/Dockhand compose files (their env lives in
  `deploy/production.env` / `deploy/dockhand.env`). Profiles: `browser`, `android`.
- **Host updater** (`scripts/update.sh`, ~70 lines): backs up the `app-data` and `workspace`
  volumes (tarball per volume under `./backups/`), pulls
  `${PDW_IMAGE_PREFIX:-ghcr.io/angelgarzadev/pi-durable-harness}/<service>:${PDW_TAG:-stable}`
  for app/runner/browser/egress (plus runner-android with `PDW_WITH_ANDROID=1`), verifies
  each image's cosign signature **by digest** against this repo's publish-images workflow
  identity (Fulcio issuer `https://token.actions.githubusercontent.com`; override with
  `PDW_COSIGN_IDENTITY_REGEXP` / `PDW_COSIGN_OIDC_ISSUER`), recreates the stack with
  `docker compose up -d --wait`, and prints the previous digests. `--dry-run` prints every
  step and runs nothing. `PDW_REQUIRE_SIGNATURES=0` waives verification on throwaway slots
  only — never on a stack you care about.
- **Rollback**: the updater prints each service's previous digest. Re-tag one
  (`docker tag <repo>@<digest> <repo>:previous`) and run `PDW_TAG=previous docker compose
  up -d`; restore the pre-update backup tarball first if the bad release changed the data
  format. The pre-Phase-6 manifest/planner/pinning machinery (`src/update-check.ts`,
  `src/update-plan.ts`, `scripts/update-plan.ts`, `scripts/release-manifest.mjs`,
  `scripts/pin-images.mjs`, the `UPDATE_*` variables and the Settings → About status) was
  removed in Phase 6.

## Operator notes

- The updater runs **on the host** with the stack's project name and env file, and reads
  `PDW_PROJECT`/`PDW_IMAGE_PREFIX`/`PDW_TAG` from that env file (refusing shell/env-file
  disagreement), so the env file itself must carry the published prefix/tag — the local-build
  `deploy/production.env` (`pi-durable-web`/`local`) is refused. Use a dedicated env file for
  published updates, e.g. `PDW_ENV_FILE=.env.update scripts/update.sh` (see docs/PRODUCTION.md).
  Rehearse with `--dry-run` first. There is no soak period: update production by hand — pulling `:main`/`:stable` images or running this script — when you're ready (docs/UPGRADING.md).
- Channels: `stable` moves only on `vX.Y.Z` releases; `main` moves on every merge to main
  (preview builds, for dev slots). There is no downgrade/major-jump planner any more — the
  tag you pull is the tag you run; read the release notes before updating.
- Losing the printed previous digests loses the easy rollback (the images stay pullable by
  digest from GHCR while you have the digest). Keep the updater output with the backup.
