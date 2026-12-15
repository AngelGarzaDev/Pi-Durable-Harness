# Upgrading

Read the section for every version between yours and the one you are installing. Each section lists what
an operator must do before `docker compose up`. Run `scripts/preflight.sh` after each step and fix every
`FAIL` line before you start the stack. `WARN` lines do not stop the start, but read them.

Volumes (`app-data`, `workspace`) are never removed by these steps. Back up `app-data` first
(see README, "Updating").

## Updating with the short updater, rollback, disk pruning

Stacks update by hand via `scripts/update.sh` on the Docker host (design in
docs/AUTO-UPDATE.md) — there is no timer any more; the operator runs it (or simply pulls
the published images for a `PDW_TAG` channel and recreates, see README "Updating").
The updater is fail-closed: it backs up the `app-data` and `workspace` volumes first
(tarball in `./backups/` by default), pulls `${PDW_IMAGE_PREFIX:-ghcr.io/angelgarzadev/pi-durable-harness}/<service>:${PDW_TAG:-stable}`
for app/runner/browser/egress (plus runner-android with `PDW_WITH_ANDROID=1`), verifies each
image's cosign signature by digest against this repo's publish-images workflow
(`PDW_REQUIRE_SIGNATURES=0` waives this on throwaway slots only), recreates the stack with
`docker compose up -d --wait`, and prints the previous digests. To roll back: re-tag a
previous digest (`docker tag <repo>@<digest> <repo>:previous`) and run
`PDW_TAG=previous docker compose up -d` (after restoring the pre-update backup if the bad
release changed the data format — data written since the backup is lost by that restore,
deliberately: new-format data the old build cannot read is worse). Read each version's
section below before updating; there is no manifest or manual-action signal any more,
so check the release notes yourself.

### Soak the `main` channel on a dev slot before production opt-in

1. On a throwaway dev/agent-slot stack (its own Compose project — never production), run
   the updater with `PDW_PROJECT=<slot project> PDW_TAG=main` (rehearse with `--dry-run`
   first). Check the command output and the slot's `/healthz` after each update.
2. Run at least three updates by hand over at least a week, including the rollback drill
   below.
3. Only then consider production: update by hand with `PDW_TAG=stable`, rehearsing with
   `--dry-run` first, and keep the manual UPDATE steps in README as the fallback.
   Production opt-in stays the owner's call.

Rollback drill (dev slot only, never production):

- Drill A (refusal before anything recreates): run `scripts/update.sh` with cosign made to
  fail (throwaway slot only, e.g. a PATH stub that exits 1). Expect a non-zero exit at
  verification with the old stack untouched and no `up -d` attempted. The stubbed-Docker
  tests in `tests/update-sh.test.ts` cover this shape; record any live drill in NOTES.
- Drill B (digest rollback): note the printed previous digests, re-tag one service's
  previous digest as `:previous`, `PDW_TAG=previous docker compose up -d` for that stack,
  and check `/healthz`. Restore the pre-update backup tarball only if the bad release
  changed the data format.

### Disk pruning after updates

- The previous digests printed by the updater stay re-pullable from GHCR by digest, but a
  network-less rollback needs the old images present locally. Do not prune aggressively
  right after an update: `docker image prune -a` / `docker system prune -a` can delete the
  rollback images.
- Safe routine cleanup: `docker image prune -f` (dangling images only) and old backup
  tarballs in `./backups/` beyond the ones you want to keep. Check `df -h` on the host
  before updating when disk is tight.

## Unreleased: browser in its own container (new secret `browser_token`)

The browser (Chrome + agent-browser) moved from the runner image into a dedicated `browser` compose service
(the one `compose.yaml`; production adds `deploy/production.env`). The runner now forwards browser commands to
it, and the folder Browser switch no longer needs Orchestrator. Before `docker compose up`:

1. Create the secret (dev: `./scripts/setup-secrets.sh` does this; prod operators create it manually):

```sh
umask 077
openssl rand -hex 32 > secrets/browser_token   # 64 hex characters, one line
chmod 600 secrets/browser_token
# Prod stack instead: deploy/production/secrets/browser_token (same steps, owner = HOST_UID from the repo `.env`)
```

Without it, the runner starts but every browser call reports the browser is not configured, and the browser
container refuses requests. Then `scripts/preflight.sh` (must end with no FAIL) and `docker compose up -d --build`.
The runner image no longer contains Chrome; `docker compose up -d browser` builds the browser image on first use.

## Unreleased: portal service removed — SSH key and hosts now in the app, and safer defaults

This version removes the portal service and its token secrets (they are no longer created or mounted),
changes the default bind address of the app, and moves the SSH key and host pins into the app.
Do the steps in order.

### 1. Mount the old volumes for one startup

Upgrading from a stack with the portal service: for one startup after updating, mount the old portal-state volume read-only at /portal-state and the old portal-ssh volume at /portal-legacy on the app service.
The app imports the SSH key and host pins once (marker file ssh/imported.json in the data dir), then remove both mounts. Old volumes are never deleted by the import.

### 2. Authorise the app's SSH key on each target host

The app now holds the SSH key (in its encrypted secret store; imported from the old volumes when you
use step 1, so existing `authorized_keys` entries stay valid). If you generate a new key in Settings →
Remote machines, install the public key shown there on each target host instead:

Append that line to `~/.ssh/authorized_keys` of the login user on each target. Put one key per line, with the
key type first (for example `ssh-ed25519 AAAA... name`). Check permissions: `~/.ssh` 700, `authorized_keys` 600,
owned by that user. Then re-add the host in the Remote machines panel (scan, check the fingerprint, confirm). Hosts from
the old volumes are imported once on the first startup with the mounts in step 1; check each one still appears in the
Remote machines panel.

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
There is also a separate production-shaped stack: Compose project `pi-durable-prod` on port 8790, run from the
same `compose.yaml` with `deploy/production.env` (deploy via `deploy/production/deploy.sh`; see
[docs/PRODUCTION.md](PRODUCTION.md)). Both stacks are owner-deployed; agents never touch either.

### 5. Check and start

```sh
scripts/preflight.sh                       # must end with no FAIL lines
docker compose up -d --build
curl -s http://127.0.0.1:8787/healthz      # prints: ok
```

### Per-host SSH servers and new folders start with no MCP servers

- Each SSH host in the app now appears as its own MCP server, `ssh-<host>`, with one tool,
  `mcp__ssh-<host>__remote_exec`. The old `mcp__portal__remote_exec` tool is no longer installed. Anything that
  refers to the old name (saved chat instructions, notes) must use the new one. The host argument is fixed by the
  server, so the model cannot pick a different host.
- Each `ssh-<host>` server has an on/off switch in the folder's MCP list, like other servers. Turn it on per folder.
- A folder created by its first chat now starts with no MCP servers on (`enabledMcp: []`). Folders that already
  exist keep their settings. Use the folder defaults to turn servers on again.
- Host names longer than 42 characters cannot become a tool name. Such a host shows as an error on its server; rename
  the host in the panel (the name must match the app's host list).
- Clearing a folder's defaults (saving an empty set) returns it to the global default, which is all servers on.

## Unreleased: retiring legacy chat-state files (Arch B6)

B3–B5 moved per-chat state (titles, models, folders, and the other chat-state kinds) from JSON
files and `settings.json` sections into `chat-state.sqlite`. Retirement deletes those legacy sources.
It is env-gated and inert until you opt in: merged B6 code alone changes nothing at boot.

Prerequisites:

- B5+ is deployed and has actually been used — real restarts, chat deletes and folder renames
  observed working in the UI, not just a green `/healthz`. Post-migration DB writes are the norm
  by then; retirement accounts for them, but soak first.
- Take a volume backup (`app-data`) before you start, as always.

Procedure:

1. Stop the stack.
2. Set `PDW_RETIRE_CHAT_STATE_LEGACY=1` in the deploy env (compose env / updater env, wherever
   the app container picks up its environment).
3. Start the stack. Confirm the log line `chat-state-retire: done` (or `chat-state-retire: resumed` if an earlier attempt crashed after committing — that means retirement finished recovering; still do the spot-checks below) and that `/healthz` answers `ok`. If the log instead shows `chat-state-retire: aborted`, nothing was deleted and the legacy files/keys are intact: read the reasons in the log line, fix the cause (usually a missing backup or migrated meta), and retry with the flag still set.
4. Spot-check in the UI: chat titles, per-chat models, folder assignments, hidden chats and
   voice chats all still look right.
5. Unset the flag at the next deploy. Harmless if left on (a later boot just resumes/finds
   nothing to do), but unset it so retirement stays a deliberate one-time act.

What it does: verifies every `migrated:<kind>` meta is present, takes `.bak-phase3` backups (once-only,
never overwriting) of `settings.json`, the 7 legacy files and `reviews.json`, plus a fresh `settings.json.bak-preretire`,
then strips the 8 per-chat keys from `settings.json` (preserving every global, including `maxSubagents`) and unlinks
the 7 legacy files plus `reviews.json`. Afterwards manual edits to those legacy files are no longer picked up — folder
assignment (like all per-chat state) is DB-only.

Rollback (before you delete the backups):

1. Stop the stack.
2. Delete `chat-state.sqlite` and any `-journal`/`-wal`/`-shm` sidecars.
3. Restore each `.bak-phase3` over its file — `settings.json.bak-preretire` for `settings.json`, and the
   `.bak-phase3` for each of `reviews.json`, `chats.json`, `chat-instructions.json`, `hidden-chats.json`,
   `chat-activity.json`, `subagent-parents.json`, `chat-folders.json` and `voice-chats.json`.
4. Start the pre-B6 binary. Writes made into `chat-state.sqlite` since migration are lost —
   that is the rollback cost. Keep the backups until the restored stack is verified, then
   delete them.

Version truth table:

| Binary | Reads | Legacy files |
|---|---|---|
| pre-B3, legacy intact | legacy files (sqlite ignored; post-migration DB writes invisible) | the live state |
| B3+ | DB | ignored |
| pre-B3, after retirement | legacy remnants (per-chat state empty/defaults, globals intact; sqlite orphaned) | retired away |

Never downgrade past B3 without restoring the backups first (rollback above).

## Restoring a .bak-phase3 backup

Before the Phase 3 startup migration or the secret import rewrites a data file, the app copies the
original once to `<file>.bak-phase3` next to it (never overwriting an existing `.bak-phase3`). Files
that can carry one: `chat-folders.json`, `workspace-config.json`, `secret-grants.json` and
`settings.json` in the data dir; `credentials.json` and `secrets.json` in the data dir; and
`ssh/hosts.json` in the data dir. No backup is taken for a file a given run does not rewrite, so an
absent `.bak-phase3` can also mean "nothing was rewritten" (or an aborted import) rather than "the file
did not exist". Restoring `credentials.json.bak-phase3` puts the plaintext keys back, and the next
startup migration/purge will move and purge them again — restore it only to recover access, then delete it.

To restore from these backups:

1. Stop the stack (`docker compose down` in the deployment directory — the app must not be running
   while you copy files back).
2. For each `<file>.bak-phase3` you want to undo, copy it back over `<file>` in the `app-data`
   volume (for example `cp <file>.bak-phase3 <file>` in the data dir; `ssh/hosts.json.bak-phase3`
   likewise inside `ssh/`). Restore only the files whose post-migration contents you want to undo;
   the backups are independent.
3. Restart the stack (`docker compose up -d`) and check `/healthz` and the affected settings.
4. Delete the `.bak-phase3` files afterwards — especially `credentials.json.bak-phase3`, which holds
   the plaintext provider keys from before the startup purge until you delete it. Treat it like any
   other plaintext key file; do not leave it sitting in the data dir.

Workspace folder renames/moves made by the migration (for example `pdw-chat-<id>` becoming
`chat-<id>`) are NOT undone by this: restoring the JSON backups does not move folders back.

## Earlier versions

No upgrade notes exist before this file. Older installs: read the git history of `compose.yaml` for the secret list.
