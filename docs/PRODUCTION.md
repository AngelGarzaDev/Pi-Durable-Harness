# Production runbook

**2026-12-09 (owner decision): production now runs on a remote host and the owner manages it manually.** Agents
must not deploy, restart or otherwise manage production, and must not treat any stack on this host (htpc) as
production. The old local production stack on htpc (`pi-durable-prod-*`, project `pi-durable-prod`) was removed
entirely on 2026-12-09 — containers, images, volumes and networks — after sitting exited for 10 days (its secret
mounts pointed at a checkout path that does not exist on htpc). The runbook below is kept as the record of how the
production stack is built and run (the owner's remote install follows the same `deploy/production` layout); it is
no longer an agent-operated procedure on this host.

The production copy is a live app in daily use. The development stack (the repository root `compose.yaml`, port
8787) is separate and can be rebuilt freely.

## Stacks

| | Production | Development |
|---|---|---|
| Compose file | `deploy/production/compose.yaml` | `compose.yaml` (repository root) |
| Compose project | `pi-durable-prod` | `pi-durable-web` |
| URL | `http://<PROD_BIND>:<PROD_PORT>` (default `http://0.0.0.0:8790`, reachable on the LAN) | `http://127.0.0.1:8787` |
| Containers | `pi-durable-prod-app-1`, `pi-durable-prod-runner-1` | `pi-durable-web-app-1`, `pi-durable-web-runner-1` |
| Chat data (volume) | `pi-durable-prod_app-data` | `pi-durable-web_app-data` |
| Workspace (volume) | `pi-durable-prod_workspace` | `pi-durable-web_workspace` |
| Secrets | `deploy/production/secrets/` | `secrets/` |
| Model | `claude-haiku-5-5` (set in compose) | Any model, for development |

Production has its own secrets, separate from development: `anthropic_api_key`, `app_token` and `runner_token`, all
mode 600. This stack has no portal service, so it needs no portal secrets. See docs/UPGRADING.md before deploying a
version that adds a secret.

The port and bind address come from `deploy/production/.env` (`PROD_PORT`, `PROD_BIND`). The defaults are port 8790
and `0.0.0.0` (all interfaces, LAN reachable). Set `PROD_BIND=127.0.0.1` to keep it local only.

Which stack runs where: production runs on the owner's remote host (project `pi-durable-prod`, no portal service,
owner-managed). On htpc there is no production stack — only development (`pi-durable-web`, port 8787) and test
stacks. Other installs, such as a TrueNAS host, may run the repository root `compose.yaml` as project
`pi-durable-web` (app, runner and portal). `deploy/production/.env` holds `HOST_UID` and `HOST_GID`, so the
containers run as your user.

## Rules

1. Never run `docker compose down -v`, `docker volume rm` or `docker system prune --volumes` on either stack.
2. Never edit or print the files under `deploy/production/secrets/` or `deploy/production/.env`.
3. Deploy production only with `deploy/production/deploy.sh`. It refuses a dirty working tree, so the commit is what
   runs. Run `docker compose up` by hand in production only if the script cannot be used.
4. Do not send test traffic to production. Use the development stack for tests.
5. Do not delete chat or workspace data without the owner's approval.

## Deploy a new version

1. Commit the change. `deploy.sh` refuses a dirty tree.
2. Back up the production data first (see [Backup](#backup)).
3. Run the deploy script:

   ```sh
   deploy/production/deploy.sh
   ```

   It builds and starts the stack, waits for `/healthz` on `PROD_PORT`, and writes `deploy/production/.deployed-commit`
   with the commit that is running.
4. Verify:

   ```sh
   curl -s http://127.0.0.1:8790/healthz        # prints: ok (use PROD_PORT if you changed it)
   cat deploy/production/.deployed-commit      # the commit you deployed
   cd deploy/production && docker compose ps   # all containers are up
   ```

   Open the UI in a browser and sign in. Send a message only when the owner asks for a model call.
5. Record the deployment in [docs/NOTES.md](NOTES.md#production-deployment-history): the commit range, the backup file
   name and the checks. Do not put tokens in the record.

## Backup

Back up the chat data to a file on the host before any change:

```sh
mkdir -p deploy/production/backup
docker run --rm -v pi-durable-prod_app-data:/data:ro alpine tar czf - -C /data . > deploy/production/backup/app-data-$(date +%F-%H%M).tgz
```

The backup directory is ignored by git. Keep backups out of git.

On SELinux hosts, a bind mount of a host directory into the backup container can fail with `Permission denied`. For
that reason the command above streams the archive to a host file instead.

## Roll back

1. Find the commit to return to: `git log --oneline`.
2. Check it out in a separate worktree, and run `deploy/production/deploy.sh` from there.
3. Restore the backup only if the data itself was damaged.

## Logs and stop

```sh
cd deploy/production
docker compose logs --tail 100 app runner
docker compose stop        # pause only; data is kept
docker compose up -d       # start again
```

Never run `docker compose down -v` on production.

## Troubleshooting

- **`EACCES: permission denied, open '/run/secrets/runner_token'`** on an SELinux Enforcing host: the secret files
  need the `container_file_t` label on SELinux enforcing hosts (`getenforce`). `deploy.sh` sets it there. Run
  `chcon -t container_file_t deploy/production/secrets/*` if the label is missing. Other systems do not need it.
