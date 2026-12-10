# Auto updates

Status (2026-12-10, agent_c): AU1 (version identity) and AU2 (GHCR publishing +
compose.registry.yaml) implemented; AU3 (host updater: pure planner in src/update-plan.ts + scripts/update.sh with cosign verify, backup, digest-pinned compose, health gate, rollback) implemented; AU4 (notify surface, src/update-check.ts read-only poller + Settings About status, no apply path) implemented; AU5 (systemd timer units in deploy/systemd/: pdw-update.service oneshot host-side, env-file driven, owner opt-in install — merging does not enable anything) REMOVED 2026-12-10 per owner request — no timer ships any more; updates are manual image pulls or hand-run scripts/update.sh; AU6 (runbook in docs/UPGRADING.md: manifest fields manualActionRequired/dataVersion/minFromVersion/composeDiffNotes, main-channel soak checklist on a dev slot before prod opt-in, rollback drill, disk-prune notes) implemented. Defaults D1–D6 from
the design below were adopted 2026-12-10 so work proceeds unattended — the owner may
override any of them in chat. Production (`pi-durable-web` on 8787) stays
owner-managed manual until the owner opts a stack in.

## What "Docker-first" means here

Staying Docker-first means updates are **published OCI images pulled by
Compose**, not source builds on the host and not code downloaded into a running
container:

- CI builds and publishes the four images (`app`, `runner`, `browser`, `portal`)
  to a registry (proposed: GHCR, see D1), tagged by release. The host never
  needs a build step or git to update. (Live-test correction: v1's updater
  DOES need the checkout's `node_modules` — `scripts/update-plan.ts` runs via
  the repo's `tsx`, so `npm ci` in the checkout is a host prerequisite. A Node-free planner is future work.)
- A release is one immutable **set**: four image digests plus the `compose.yaml`
  that goes with them and a small manifest (below). The stack always moves as
  a set — never the app alone — because the services talk token-authenticated
  protocols to each other (runner, browser, portal) and version skew between
  them is a bug class we do not need.
- Containers stay exactly as unprivileged as today: read-only rootfs,
  `cap_drop: [ALL]`, no Docker socket in any service (DESIGN.md trust
  boundary). Whatever applies the update lives **on the host, outside the
  stack**, because applying an update is host-root-equivalent power and must
  not be reachable from the app, let alone from a model tool call.

## Why this is architectural, not a script

Today an update is: `git pull` on the host, read UPGRADING.md, back up
`app-data` by hand, `docker compose up -d --build`, check `/healthz`. Images
are `:local` build artifacts, `package.json` still says `1.0.0`, no image
carries a version, and `/healthz` answers only `ok`. Auto-updating safely
needs five new pieces, in dependency order:

1. **Identity** — every image stamped with version + git SHA (build arg +
   OCI labels), and the app able to report its own version (authenticated
   settings payload; `/healthz` stays plain `ok` for healthchecks).
2. **Distribution** — CI publish + signing (cosign keyless via GitHub OIDC,
   provenance/SBOM attestations), semver release tags `vX.Y.Z`, a `main`
   preview channel, and Compose able to reference registry images by digest
   while keeping the `:local` build path for development.
3. **Release bundle + manifest** — images alone are not enough: a release that
   adds a secret (e.g. `browser_token` did) or changes Compose would strand an
   old compose file. So the bundle ships its own pinned `compose.yaml` +
   manifest: `{version, channel, digests[4], dataVersion range,
   minFromVersion, manualActionRequired, composeDiffNotes}`.
4. **Host updater** — the only privileged piece: fetch manifest → verify
   signatures → refuse if manual action is required or the jump is too far →
   quiesce + back up state → `docker compose pull` → recreate → wait for **all
   four** healthchecks → on any failure, roll back to the previous digest set
   (and restore the backup only if the new version migrated data forward).
5. **Notify surface** — the app may *show* "update available X → Y" in
   Settings (read-only poll of the manifest, cached, opt-out). Showing is
   safe; applying from the browser is a separate, later decision (D4).

Data discipline is the hard constraint, already noted in README "Updating":
a newer version may write data an older one cannot read. So: every release
declares a data-format version, migrations follow expand–contract (new code
reads old+new formats; removal only in a later release), downgrades are
refused by the updater, and a pre-update backup of `app-data` + `portal-state`
is mandatory (workspace files are user files; excluded by default, as in the
current README backup recipe).

## Options considered for the applier

| Option | Verdict |
|---|---|
| Watchtower (containrrr) | **Rejected.** Archived/unmaintained Dec 2025. Also: socket in a container, per-container updates (no atomic 4-image set), no backup/migration gating. |
| What's Up Docker (WUD) | Possible later for notify/auto-update; actively maintained and its docker-compose trigger has healthcheck rollback. But it still puts a Docker-socket container next to the stack, knows nothing about our backups, data versions, or manual-action releases, and compose rollback has had bugs (getwud/wud#1368). Revisit in AU5 spike only if the host script proves insufficient. |
| Dockhand auto-update | Viable **only if** the production host is Dockhand-managed (a draft Dockhand stack exists in `deploy/dockhand/`, never deployed). Dockhand auto-update is per-container on a schedule — no stack-atomic set, backup, or health-gated rollback today. The host script below works with or without Dockhand. |
| In-app self-update (docker.sock sidecar called by the app) | **Deferred past v1.** Cleanest UX ("Update now" button) but the socket is host-root; even a scoped updater service widens the app's blast radius (the app already holds the provider keys and portal admin token). If ever built: separate token, allowlisted operations only (pull these digests, recreate this project, report health), never exposed as a model tool, re-auth gated like secrets. See D4. |
| **Host-side updater script, run by hand (recommended)** | `scripts/update.sh` (AU3) run by hand on the Docker host (no timer ships any more), or simply pull the published `:stable`/`:main` images and recreate. No new container, no socket inside the stack, full control of backup/health/rollback, works on any Compose host. Downside: lives on the host, so a GUI-only host (Dockhand without SSH) cannot use it — that is D2. |

## Failure behaviour (fail-closed)

Staying on the old version is always the default outcome of any doubt:

- Registry unreachable / signature invalid / manifest malformed → do nothing,
  log, retry next tick.
- `manualActionRequired` (new secret, volume or network change, major jump,
  compose change the operator must review) → never auto-apply; the manifest
  and Settings surface say what to do by hand (today: an UPGRADING.md entry).
- Disk pressure (images are large; the browser image carries Chrome) → the
  updater checks free space before pulling (planner free-space floor;
  `PDW_REQUIRED_BYTES`, e.g. 1 GiB) and keeps the previous
  digest set after a successful update for rollback. It does NOT prune images
  automatically (live-test wording fix): operators prune dangling images by
  hand (`docker image prune -f`) once the new version has soaked.
- Health gate fails for any service → recreate the previous digest set; if the
  new version already migrated data, restore the pre-update backup first and
  say so loudly. A rollback that cannot complete leaves the stack down with
  clear logs rather than half-upgraded — that is the honest failure mode.
- Mid-update browser disconnects are expected and harmless: the app restarts,
  chats and data are in volumes, parked questions survive in Pi Durable.

## Channels and opt-in

Per stack, environment only (host-side config, never settable from a chat):

- `UPDATE_MODE=off|notify|auto` — default `off` for dev/agent slots,
  owner-chosen for production.
- `UPDATE_CHANNEL=stable|main` — `stable` = GitHub Releases (`vX.Y.Z`);
  `main` = preview builds per merge, for the owner's own test slot only.
- Auto-apply never crosses a major version and never applies a release whose
  `minFromVersion` is ahead of the running one.

Manual deploys (no updater) choose the channel by image tag, not by env:
`compose.stable.yaml` pins all four images to `:stable` (published on `vX.Y.Z`
releases, `latest` kept as an alias) and `compose.main.yaml` pins `:main`
(published on every merge to main). Layer one on `compose.yaml` and pull — no
`PDW_VERSION`/`.env` setting is involved. `compose.registry.yaml` (the old
`PDW_VERSION`-interpolated file) remains only as the host updater's digest-pin
template. The `UPDATE_CHANNEL`/`PDW_UPDATE_CHANNEL` envs above are a different
thing: they select which signed *manifest* the notify poller/updater accepts,
and a channel mismatch is refused fail-closed — that check stays.

## Steps (detail in PLAN Goal 15)

- **AU1 Identity**: version/SHA build args → OCI labels → app reports version.
- **AU2 Distribution**: CI publishes signed `:vX.Y.Z`/`main` images to GHCR;
  Compose registry override with digest pinning; `:local` build path unchanged.
- **AU3 Host updater**: `scripts/update.sh` + dry-run + unit-tested decision
  logic (pure planner: manifest + current state → apply/refuse/rollback plan),
  backup, health gate, rollback drill on a dev slot.
- **AU4 Notify**: Settings shows current vs available version from a cached,
  opt-out manifest poll. Read-only; no apply path.
- **AU5 Apply trigger — REMOVED 2026-12-10**: the systemd timer units
  shipped in AU5 were deleted per owner request; applying an update is
  manual (pull images + recreate, or hand-run AU3 by hand).
- **AU6 Runbook**: UPGRADING.md entries gain the manifest fields; rollback
  drill documented; dev-slot `main` channel soak before any prod opt-in.

## Open decisions for the owner

Recommended defaults in brackets; AU2+ should not start until D1–D3 settle.

- **D1 Registry**: publish to public GHCR under `AngelGarzaDev/Pi-Durable-Harness`
  (images contain no secrets; pull needs no credentials) [recommended], or
  private GHCR/Docker Hub (host then needs a read-only pull token, held on the
  host only — never in a container), or self-hosted registry?
- **D2 Host control**: does the production host allow a systemd timer / cron
  script [recommended], is it Dockhand/Portainer GUI-only, or is SSH access
  the owner's own manual path we should not automate? **Superseded
  2026-12-10**: the owner chose manual updates — no systemd timer ships;
  hand-run `scripts/update.sh` or pull `:stable`/`:main` images.
- **D3 Trigger**: notify-only first (AU4), then scheduled auto-apply in a
  window [recommended], or one-click in the UI from day one (forces D4)?
- **D4 In-app apply**: accept a hardened updater sidecar with the Docker
  socket later [defer; not v1], or never — host-side only?
- **D5 Signing**: require cosign verification in the updater before applying
  [recommended; cheap with keyless OIDC], or trust registry tags only for v1?
- **D6 Backup retention**: keep how many pre-update backups / previous digest
  sets on the host, given disk pressure [keep last good set + 2 backups]?

## Non-goals

Kubernetes/Helm, non-Docker installs, applying updates from a model tool or a
chat, auto-crossing major versions or manual-action releases, updating Docker
itself, and offline/air-gapped tarball installs (possible later: the same
updater gains a `docker load` path; the manifest format already allows it).
