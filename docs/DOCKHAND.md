# Dockhand stack

Dockhand runs the same single `compose.yaml` as every other deployment (Phase 6), from
published images — there is no build context for Dockhand to get wrong, and the old
self-contained `deploy/dockhand/compose.yaml` (whose git-URL build context pointed at a
subfolder that does not exist) is gone.

Setup:

1. Create a Dockhand stack and paste the repo's `compose.yaml` as its compose file.
2. Set the stack variables from `deploy/dockhand.env`:
   - `PDW_PROJECT=pi-durable-dockhand`
   - `APP_BIND` / `APP_PORT` — the LAN address and host port to publish (defaults
     `192.168.1.30` / `8790` in the example; change them to your host's values)
   - `PDW_SECRETS_DIR` — an **absolute host path** the Docker daemon can see (for example
     `/mnt/<pool>/pi-durable/secrets`) holding `anthropic_api_key`, `app_token`,
     `runner_token`, `master_key` and `browser_token`, mode 600, owned by the host uid/gid
     in `HOST_UID`/`HOST_GID`. Relative paths only work if Dockhand's stack directory is
     the same path on the host.
   - `PDW_IMAGE_PREFIX=ghcr.io/angelgarzadev/pi-durable-harness`, `PDW_TAG=stable`
   - `COMPOSE_PROFILES=browser`
3. Pull and start the stack from Dockhand. Every service runs as
   `${HOST_UID:-1000}:${HOST_GID:-1000}` so the secret files and volume contents owned by
   your host user stay readable.
4. Back up `master_key` off the host: losing it loses every stored secret (the encrypted
   store is mandatory; the app refuses to start without it).

Updating: bump `PDW_TAG` to the new channel/version in the stack variables and re-pull /
recreate from Dockhand, or run `scripts/update.sh` on the Docker host with
`PDW_PROJECT=pi-durable-dockhand` and the same env values — it backs up both volumes,
pulls, verifies each image's cosign signature by digest, recreates, waits for health and
prints the previous digests for rollback (see docs/AUTO-UPDATE.md).

The runner uses the shipped seccomp profile (`deploy/seccomp-runner.json`) by default; if
bubblewrap fails on your kernel, set `PDW_SECCOMP=unconfined` as the documented fallback.
