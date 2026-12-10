# Host auto-update timer (AU5)

`pdw-update.timer` fires `pdw-update.service` weekly (Monday 04:30 plus up
to 1h random delay; `Persistent=true` runs a missed firing at next boot).
The service runs this repo's `scripts/update.sh` **on the Docker host** —
no `docker.sock` inside any app container (decisions D2/D4 in
`docs/AUTO-UPDATE.md`). The script is fail-closed: cosign verification per
image digest, disk-space check, backup of app-data + portal-state, health
gate on all four services, and rollback (with backup restore when the
failed candidate had migrated data) before it reports failure.

**Production opt-in is the owner's.** Nothing here deploys or enables
itself; merging AU5 only adds these files to the repo.

## Install (on the Docker host, by the owner)

1. Check out (or update) this repo on the host, e.g. at `/opt/pi-durable-web`,
   with dependencies installed (`npm ci`) — `update.sh` uses the repo's
   `tsx` for its pure planner (`scripts/update-plan.ts`).
2. Create the env file from the example and edit it (project, mode,
   channel, manifest URL):

   ```sh
   sudo install -m 600 deploy/systemd/pdw-update.env.example /etc/pdw-update.env
   sudoedit /etc/pdw-update.env
   ```

3. Adjust `User=`, `WorkingDirectory=` and the `ExecStart=` path in
   `pdw-update.service` to where the checkout actually lives and to a user
   that may talk to the Docker daemon (docker group) and read the repo.
4. Install and enable:

   ```sh
   sudo cp deploy/systemd/pdw-update.service deploy/systemd/pdw-update.timer /etc/systemd/system/
   sudo systemctl daemon-reload
   sudo systemctl enable --now pdw-update.timer
   systemctl list-timers pdw-update.timer
   ```

5. Rehearse by hand before trusting the timer (dry-run first, then a real
   run against a dev/agent slot — see `docs/UPGRADING.md`):

   ```sh
   scripts/update.sh --manifest "$PDW_MANIFEST_URL" --dry-run
   sudo systemctl start pdw-update.service
   journalctl -u pdw-update.service -n 100 --no-pager
   ```

## Modes

`PDW_UPDATE_MODE` in `/etc/pdw-update.env` is the applying switch:

- `auto` — apply a newer signed digest set when the planner allows it.
- `notify` — check only; the planner refuses before touching Docker, and
  the refusal is logged. The in-app Settings → About panel (AU4) shows the
  same state read-only.
- `off` — never apply.

Recommended path (D3): run in-app `notify` first, rehearse `update.sh` by
hand on a dev slot, then set `auto` + enable the timer.

## Troubleshooting

- `journalctl -u pdw-update.service` — every run logs its decision.
- Exit 3 = planner refused (expected for already-current in some modes is
  exit 0; refusals list their reason in the log). Exit 4 = health gate
  failed and rollback was attempted; check `update-state/` for
  `previous.json` (last-good set) and the newest backup.
- State and backups live in `<repo>/update-state/` (git-ignored). The
  previous digest set is kept until the *next* successful update (D6).
- Cron equivalent: `30 4 * * 1 /opt/pi-durable-web/scripts/update.sh --manifest <url>`
  with the same env file sourced — systemd is preferred because of
  `Persistent=true` and journal logging.
