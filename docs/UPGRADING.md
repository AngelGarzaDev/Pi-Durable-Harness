# Upgrading

Read the section for every version between yours and the one you are installing. Each section lists what
an operator must do before `docker compose up`. Run `scripts/preflight.sh` after each step and fix every
`FAIL` line before you start the stack. `WARN` lines do not stop the start, but read them.

Volumes (`app-data`, `workspace`, `portal-state`) are never removed by these steps. Back up `app-data` first
(see README, "Updating").

## Unreleased: browser in its own container (new secret `browser_token`)

The browser (Chrome + agent-browser) moved from the runner image into a dedicated `browser` compose service
(dev `compose.yaml` and prod `deploy/production/compose.yaml`). The runner now forwards browser commands to
it, and the folder Browser switch no longer needs Orchestrator. Before `docker compose up`:

1. Create the secret (dev: `./scripts/setup-secrets.sh` does this; prod operators create it manually):

```sh
umask 077
openssl rand -hex 32 > secrets/browser_token   # 64 hex characters, one line
chmod 600 secrets/browser_token
# Prod stack instead: deploy/production/secrets/browser_token (same steps, owner = HOST_UID in deploy/production/.env)
```

Without it, the runner starts but every browser call reports the browser is not configured, and the browser
container refuses requests. Then `scripts/preflight.sh` (must end with no FAIL) and `docker compose up -d --build`.
The runner image no longer contains Chrome; `docker compose up -d browser` builds the browser image on first use.

## Unreleased: portal admin token, per-host SSH, and safer defaults

This version adds a second portal secret, changes the default bind address of the app, and moves the SSH
trust files into the portal. Do the steps in order.

### 1. Create the new secret: `portal_admin_token`

The root `compose.yaml` now requires `secrets/portal_admin_token`. Without it the portal admin API does not
start, and the Create key action in the UI fails. Older versions of the portal logged `admin token missing`
and kept serving MCP, so the failure was easy to miss. The current start script exits instead.

```sh
umask 077
openssl rand -hex 32 > secrets/portal_admin_token   # 64 hex characters, one line
chmod 600 secrets/portal_admin_token
# Owner must be the HOST_UID in .env (the containers run as that user):
sudo chown "$(sed -n 's/^HOST_UID=//p' .env)" secrets/portal_admin_token
# SELinux enforcing hosts only (Fedora, Bazzite, RHEL). Skip if `getenforce` says Disabled or Permissive:
chcon -t container_file_t secrets/portal_admin_token
```

Check the file is not empty: `wc -c secrets/portal_admin_token` must print 65. Do not paste the value anywhere.

Restarting a container does not re-read a secret. Recreate the portal after you add the file:

```sh
docker compose up -d --force-recreate portal
```

### 2. Authorise the portal's SSH key on each target host

The portal now owns the SSH key (volume `portal-state`). The app no longer has an SSH client. A host that
worked before still needs its key authorised for the portal user:

```sh
docker compose exec portal cat /state/ssh/id_ed25519.pub
```

Append that line to `~/.ssh/authorized_keys` of the login user on each target. Put one key per line, with the
key type first (for example `ssh-ed25519 AAAA... name`). Check permissions: `~/.ssh` 700, `authorized_keys` 600,
owned by that user. Then re-add the host in the Hosts panel (scan, check the fingerprint, confirm). Hosts from
the old app-side store are imported once on start; check each one still appears in the Hosts panel.

### 3. The app is published on 0.0.0.0 by default (LAN access)

`compose.yaml` binds the app to `${APP_BIND:-0.0.0.0}`. This reverts the `127.0.0.1` default from PR #22, which broke LAN access (502 from a proxy) on the TrueNAS install. Other devices
on your network can reach it on port 8787 unless you restrict it. To keep the app on this machine only, set this in `.env`:

```sh
APP_BIND=127.0.0.1
```

Then run `docker compose up -d`. `scripts/preflight.sh` reports the address it finds. Keep the sign-in token private
either way.

### 4. Production stack (`deploy/production`)

The production port is no longer hard-coded to a LAN address. `deploy/production/compose.yaml` publishes
`${PROD_BIND:-0.0.0.0}:${PROD_PORT:-8790}` (default changed 2026-12-05 from 127.0.0.1). To keep it local only, set in `deploy/production/.env`:

```sh
PROD_BIND=127.0.0.1
```

`deploy/production/deploy.sh` reads `PROD_PORT` and `PROD_BIND` from that file. `PROD_CHECK_HOST` overrides the
host it uses for the health check (default `127.0.0.1`; `0.0.0.0` is mapped to `127.0.0.1` for the check).

### 5. Check and start

```sh
scripts/preflight.sh                       # must end with no FAIL lines
docker compose up -d --build
curl -s http://127.0.0.1:8787/healthz      # prints: ok
```

### Per-host SSH servers and new folders start with no MCP servers

- Each SSH host in the portal now appears as its own MCP server, `ssh-<host>`, with one tool,
  `mcp__ssh-<host>__remote_exec`. The old `mcp__portal__remote_exec` tool is no longer installed. Anything that
  refers to the old name (saved chat instructions, notes) must use the new one. The host argument is fixed by the
  server, so the model cannot pick a different host.
- Each `ssh-<host>` server has an on/off switch in the folder's MCP list, like other servers. Turn it on per folder.
- A folder created by its first chat now starts with no MCP servers on (`enabledMcp: []`). Folders that already
  exist keep their settings. Use the folder defaults to turn servers on again.
- Host names longer than 42 characters cannot become a tool name. Such a host shows as an error on its server; rename
  the host on the portal side (the name must match the portal's host list).
- Clearing a folder's defaults (saving an empty set) returns it to the global default, which is all servers on.

## Earlier versions

No upgrade notes exist before this file. Older installs: read the git history of `compose.yaml` for the secret list.
