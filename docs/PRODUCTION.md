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

Updating published images:

```sh
PDW_PROJECT=pi-durable-prod PDW_ENV_FILE=deploy/production.env PDW_IMAGE_PREFIX=ghcr.io/angelgarzadev/pi-durable-harness PDW_TAG=stable scripts/update.sh --dry-run
PDW_PROJECT=pi-durable-prod PDW_ENV_FILE=deploy/production.env PDW_IMAGE_PREFIX=ghcr.io/angelgarzadev/pi-durable-harness PDW_TAG=stable scripts/update.sh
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
  CA instead). Ports 80/443 must be reachable for issuance and renewal.
- Set `TRUST_PROXY=1` and `SECURE_COOKIES=1` in the same env file, so the app keys its login rate
  limits on Caddy's `X-Forwarded-For` and marks the session cookie `Secure`. Leave both off when
  the profile is not in use. The app believes `X-Forwarded-For` only from Caddy's pinned edge
  address (`TRUSTED_PROXY_IPS`, default `172.31.254.10` in `compose.yaml`), so a client reaching
  the app's published port directly gets its own socket address as its rate-limit bucket and
  cannot spoof a fresh one per attempt; set `TRUSTED_PROXY_IPS` yourself if you front the app
  with a different proxy. Also set `APP_BIND=127.0.0.1` for https deployments so the plain-HTTP
  port is not reachable from the LAN (Caddy still reaches the app over the docker network).
- Start with `--profile https` (or `COMPOSE_PROFILES=https` in the env file). Ports follow
  `APP_BIND` (`PDW_HTTP_PORT`/`PDW_HTTPS_PORT` override 80/443).
