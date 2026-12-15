# Production stack (pi-durable-prod, port 8790)

The production-shaped stack runs the same reviewed `compose.yaml` as development, with
`deploy/production.env` supplying the differences (Phase 6: the separate
`deploy/production/compose.yaml` is gone). From the repo root:

```sh
docker compose -p pi-durable-prod --env-file deploy/production.env up -d
```

`deploy/production.env` sets: project `pi-durable-prod`, host port `8790`
(`APP_BIND`/`APP_PORT`), secrets in `./deploy/production/secrets`, local image prefix/tag
(`pi-durable-web`/`local` — set `PDW_IMAGE_PREFIX=ghcr.io/angelgarzadev/pi-durable-harness`
and `PDW_TAG=stable` to pull published images instead), and `COMPOSE_PROFILES=browser`.

Secrets: `anthropic_api_key`, `app_token`, `runner_token`, `master_key` and
`browser_token`, mode 600, owned by your host uid/gid. `scripts/setup-secrets.sh` generates
them into `./secrets/` — copy that directory to `deploy/production/secrets/`, or create the
files there directly. **Back up `master_key` off the host**: losing it loses every stored
secret (the store is mandatory since Phase 4; the app refuses to start without it).

Deploying a committed change (refuses a dirty tree, health-checks after):

```sh
deploy/production/deploy.sh
```

Updating published images: the updater reads `PDW_PROJECT`/`PDW_IMAGE_PREFIX`/`PDW_TAG` from its env
file (the same file compose interpolates from) and refuses when the shell disagrees, so the env file
itself must carry the published values — `deploy/production.env` pins the local build
(`PDW_IMAGE_PREFIX=pi-durable-web`, `PDW_TAG=local`) and will be refused. Point the updater at an env
file carrying the published prefix/tag for this project (for example a dedicated `.env.update`):

```sh
PDW_ENV_FILE=.env.update scripts/update.sh --dry-run
PDW_ENV_FILE=.env.update scripts/update.sh
```

Notes:

- This stack is the production-shaped `pi-durable-prod` on 8790. The canonical live
  instance (`pi-durable-web`, port 8787) is deployed by hand by the owner; agents never
  build, start, stop or recreate either production stack.
- The runner needs the shipped seccomp profile (`deploy/seccomp-runner.json`, the default
  in `compose.yaml`). On a kernel where bubblewrap fails with it, set
  `PDW_SECCOMP=unconfined` in the env file as the documented fallback (see
  docs/BUG-BASH-SANDBOX.md). `apparmor=unconfined` stays (a custom AppArmor profile must
  be installed on the host).
- Before any update that changes data formats, take the volume backup the updater makes
  (or `docker run` tar of `pi-durable-prod_app-data` and `pi-durable-prod_workspace`) and
  keep `master_key` with it.

## HTTPS (optional Caddy profile)

`compose.yaml` has a `caddy` service behind the `https` profile that reverse-proxies the app
(`deploy/Caddyfile`) and terminates TLS. To enable it:

- Set `PDW_DOMAIN` in the env file to a public hostname that resolves to this host (Caddy obtains
  and renews a Let's Encrypt certificate for it; the default `localhost` name uses Caddy's internal
  CA instead). Unset or empty, `PDW_DOMAIN` defaults to `localhost`. Ports 80/443 must be reachable
  for issuance and renewal.
- Set `TRUST_PROXY=1` and `SECURE_COOKIES=1` in the same env file, so the app keys its login rate
  limits on Caddy's `X-Forwarded-For` and marks the session cookie `Secure`. Leave both off when
  the profile is not in use.
- With the https profile, `APP_BIND=127.0.0.1` is required for the app port only — the app port
  (8787) must not be published beyond loopback, or a client can reach the app directly, bypassing
  Caddy. Caddy's 80/443 follow `PDW_PUBLIC_BIND` instead (default `0.0.0.0`;
  `PDW_HTTP_PORT`/`PDW_HTTPS_PORT` override the 80/443 ports), independent of `APP_BIND`, so the
  loopback app bind does not make Caddy loopback-only. Migration note: users who previously pinned
  Caddy via a specific `APP_BIND` IP must now set `PDW_PUBLIC_BIND` to that IP, or Caddy binds
  `0.0.0.0`.
- Set `TRUSTED_PROXY_CIDRS` to Caddy's exact edge-network IP (`/32` preferred): `X-Forwarded-For`
  is trusted only from those peers (empty = socket-IP bucket for everyone, never a spoofable
  per-header bucket). Avoid the whole edge subnet — it includes the bridge gateway, so a
  docker-proxy peer could spoof `X-Forwarded-For` if 8787 were exposed.
- Start with `--profile https` (or `COMPOSE_PROFILES=https` in the env file).
