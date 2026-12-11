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
PDW_PROJECT=pi-durable-prod PDW_ENV_FILE=deploy/production.env PDW_TAG=stable scripts/update.sh --dry-run
PDW_PROJECT=pi-durable-prod PDW_ENV_FILE=deploy/production.env PDW_TAG=stable scripts/update.sh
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
