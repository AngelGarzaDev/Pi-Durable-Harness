# Upgrading

Read the section for every version between yours and the one you are installing. Each section lists what
an operator must do before `docker compose up`. Run `scripts/preflight.sh` after each step and fix every
`FAIL` line before you start the stack. `WARN` lines do not stop the start, but read them.

Volumes (`app-data`, `workspace`, `portal-state`) are never removed by these steps. Back up `app-data` first
(see README, "Updating").

## Auto-update releases: manifest fields, rollback drill, disk pruning

Stacks opted into host updates (design in docs/AUTO-UPDATE.md) apply a
published release manifest by hand via `scripts/update.sh` — there is no
systemd timer any more; the operator runs it (or simply pulls the published
`:stable`/`:main` images and recreates, see README "Updating"). The planner is fail-closed; these fields decide what
happens, and every version section below only exists for releases whose
manifest carries them:

| Field | Meaning | Operator action |
|---|---|---|
| `version` | Release version (`X.Y.Z` stable; `main-<shortsha>` preview). | None; shown in Settings → About. |
| `channel` | `stable` or `main`; must match `PDW_UPDATE_CHANNEL`. | A mismatch is refused. Fix the env file, never the manifest. |
| `images` | `{app, runner, browser, portal}` entries `{repository, digest}` (sha256), all four required. Built by `scripts/release-manifest.mjs`. Until the CI manifest-publishing job lands on `main`, no `update-manifest.json` is published at the default URLs (they 404) — see README "Host auto-update". | A missing/malformed digest is refused. |
| `dataVersion` | Data-format version inside the volumes. | If higher than installed, the update migrates data; a health-gate rollback then restores the pre-update backup (data written since the backup is lost — that restore is deliberate: new-format data the old build cannot read is worse). |
| `minFromVersion` | Oldest installed version allowed to apply this release. | Below it the planner refuses: upgrade stepwise by hand through intermediate releases first. |
| `manualActionRequired` | True when the release needs human steps (new secret, compose change, migration). | **Never auto-applies.** Read `composeDiffNotes` and this version's section below, do the manual steps, then re-run `scripts/update.sh` by hand. |
| `composeDiffNotes` | Plain-text summary of compose/config changes in the release. | Review whenever `manualActionRequired` is true; skim it for every release. |

Also enforced by the planner: no downgrade, no major-version jump without
`--allow-major`, cosign signatures on every digest
(`PDW_REQUIRE_SIGNATURES=1`; `0` is a throwaway-slot testing waiver only),
and a free-disk check before anything stops.

### Soak the `main` channel on a dev slot before production opt-in

1. On a throwaway dev/agent-slot stack (its own Compose project — never
   production), export `PDW_PROJECT=<slot project>`,
   `PDW_UPDATE_CHANNEL=main`, `PDW_UPDATE_MODE=auto` in your shell (or an
   env file you source by hand before running update.sh).
2. Bootstrap once: `scripts/update.sh --init-current <installed-release.json>`
   (or let the first successful update write `update-state/current.json`).
3. Run at least three updates by hand over at least a week
   (`scripts/update.sh --manifest <url-or-path>`), including the rollback
   drill below. Check the command output and the slot's `/healthz` after each.
4. Only then consider the production stack: set
   `PDW_UPDATE_CHANNEL=stable`, rehearse by hand first
   (`--dry-run`, then one manual apply), and keep the manual UPDATE steps
   in README as the fallback. Production opt-in stays the owner's call.

Rollback drill (dev slot only, never production):

- Drill A (refusal before anything stops): run update.sh with a candidate
  manifest whose `app` digest is bogus and `PDW_REQUIRE_SIGNATURES=0`
  (throwaway slot only). Expect exit 1 at pull/verify time with the old
  stack untouched.
- Drill B (health-gate rollback): if a known-bad published build is
  available, apply it on the throwaway slot with signatures waived and
  expect exit 4, rollback to the digests in `update-state/previous.json`,
  healthy `/healthz`, and — when the candidate raised `dataVersion` — the
  pre-update backup restored. If no known-bad build exists, drill B is
  covered by the stubbed-Docker drill in `tests/update-sh.test.ts`; record
  that limitation in NOTES and sign it off before production opt-in.

### Disk pruning after updates

- `update.sh` keeps the last-good digest set (in `update-state/previous.json`)
  until the *next* successful update, and keeps the newest
  `PDW_KEEP_BACKUPS` (default 2) backups. Do not prune aggressively in
  between: `docker image prune -a` / `docker system prune -a` right after an
  update can delete the rollback images (they remain re-pullable by digest
  from GHCR, but a network-less rollback then fails).
- Safe routine cleanup: `docker image prune -f` (dangling images only),
  old `update-state/backups/` beyond the retention count. Check
  `df -h` on the host; the planner's free-space check refuses updates when
  disk is tight instead of failing mid-flight.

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

### 4. Production stack

Production is the Compose project `pi-durable-web` on port 8787 (per AGENTS.md: the user's live instance,
the session this chat runs in). The user deploys it by hand; agents never deploy, restart or otherwise touch it.
There is no separate production copy or runbook to upgrade — earlier `deploy/production` (8790) instructions are
superseded by this definition.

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
