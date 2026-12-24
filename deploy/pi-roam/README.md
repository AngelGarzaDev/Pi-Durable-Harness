# Pi Roam in Docker — production stack

Two containers: **Caddy** is the front door (your domain, automatic HTTPS) and
**Pi Roam** sits behind it on loopback, reachable from nowhere else. Everything
Pi Roam saves — including the keys that decrypt its secrets — lives in one
private Docker volume the stack creates for you. There is nothing to install,
create or `chmod` on the host; Docker does it all on first start.

One wrinkle, in plain terms: this Pi Roam release (1.11.0) only ever listens
on its own machine's loopback address, and it refuses a web address until that
address has been added inside Pi Roam itself. So the stack does two things to
make that workable, both automatically:

- Caddy runs **inside Pi Roam's own network space**, so it can reach Pi Roam
  over loopback and pass your domain through.
- A **localhost ladder** (`http://127.0.0.1:8799` on this machine only) lets
  you do the very first sign-in before your domain is added. It is bound to
  this machine's loopback, so nobody on the network can reach it — and a
  sign-in token is still required there, same as everywhere else.

## Before the first start (one-time)

1. **Pick the web address** — for example `pi.yourdomain.com` — and point its
   DNS at this server (an `A` record to its public IPv4 address; add `AAAA`
   too if it has public IPv6).
2. **Open ports 80 and 443** on this server/firewall/router to this machine.
   Caddy needs port 80 to prove the domain is yours and get the certificate.
   (Some home connections and ISPs block these ports or hide you behind
   CGNAT; then Let's Encrypt cannot verify the domain and HTTPS will not
   start — that is a connection problem, not a Pi Roam one.)
3. **Put the address in `.env`** (in this folder; copy `.env.example` to
   `.env` if you don't have one — your `.env` stays local and is not
   committed): uncomment `PI_ROAM_DOMAIN=` and set your address. The stack
   refuses to start while it is missing.

## Start it

```sh
cd deploy/pi-roam
docker compose up -d --build
```

That one command builds the Pi Roam image (pinned Node 26.15.1 + Pi Roam
1.11.0) and starts both containers. They come back after reboots on their own.

## First sign-in

1. Look at Pi Roam's logs — in your Docker UI, or `docker compose logs pi-roam`.
   The start-up line contains your **owner link**. Treat it like a password:
   anyone with it can sign in as the owner.
2. Open that link **on this machine** — in a browser on the server itself, or
   from your own computer through an SSH tunnel to this machine
   (`ssh -L 8799:127.0.0.1:8799 your-server`, then open the link locally).
   The link points at `127.0.0.1` on purpose: that is the ladder, and it works
   before your domain is added. Use it promptly; if it has expired, make a
   fresh one from inside the container:

   ```sh
   docker compose exec pi-roam pi-roam status --dir /data/pi   # sanity check
   ```

   (A fresh owner link can also be printed by restarting the stack: the
   start-up log line always carries a new one. Restart **both** containers —
   see the warning under Day to day.)
3. Once signed in, open **Settings → Public address** and add your domain.
   From then on, your domain works from any browser or phone, and invite
   links point at it. Your domain refusing you for the first minutes is
   Pi Roam by design, not a fault — it only admits addresses that have been
   added there.
4. From now on, just use `https://your-domain`. Add your model providers in
   the UI as usual. No API keys go in any file here — Pi Roam keeps them
   encrypted in its volume.

The ladder stays afterwards as a loopback-only way in from the machine itself
(useful if the domain or certificate ever breaks). It never leaves the
machine: `127.0.0.1` in the publish rule means other computers cannot reach it.

## Day to day

| Job | How |
| --- | --- |
| Status | `docker compose ps` / `docker compose exec pi-roam pi-roam status --dir /data/pi` |
| Logs | `docker compose logs -f pi-roam` (also has the owner link — keep private) |
| Restart | `docker compose restart` — **always both containers, never pi-roam alone** (see warning below) |
| Stop | `docker compose down` (data stays in the volumes) |
| Update | Set `PI_ROAM_VERSION=` in `.env` to the new exact release, back up first (below), then `docker compose up -d --build` |
| Roll back | Set `PI_ROAM_VERSION=` back to the previous release and rebuild. Check the release notes first: a newer Pi may have written data an older one cannot read — restore from backup if so. |

> ⚠️ **Never restart (or let crash-restart) `pi-roam` on its own.** Caddy
> lives inside Pi Roam's network space; if Pi Roam's container restarts
> alone, it gets a new network space and Caddy is stranded in the old one —
> both containers look "running" while the site is dead. `docker compose
> restart` (both) or `docker compose up -d` after a crash is the safe move.
> If the site is dead but both containers show running, restart both.

## Backups — read this part

Back up the **`pi_roam_data`** volume (Docker UI → Volumes → Download, or your
usual volume-backup tooling), including the hidden `.pi.secrets-key-…`
folders beside `pi/` inside it. Those keys decrypt every secret Pi Roam has
saved; a backup without them cannot restore your sign-ins. The volume is
self-contained, so one backup really is the whole Pi.

Stop the stack while backing up so files are copied between writes:
`docker compose down`, back up, `docker compose up -d`.

Your backups contain your sign-ins and secrets — encrypt them.

Never delete the `.pi.secrets-key-…` folders from the volume. Discarding the
whole volume on purpose is the only clean reset, and it loses everything.

Also back up (or accept re-issuing) the Caddy volumes `pi_roam_caddy_data` /
`pi_roam_caddy_config`: they hold the certificate authority account and your
certificates. Losing them only means Caddy fetches a fresh certificate —
backing them up too avoids Let's Encrypt's duplicate-certificate limits if
restores happen often.

## What's in the volume (`pi_roam_data` mounted at `/data`)

| Path | What |
| --- | --- |
| `pi/` | Pi Roam itself (`--dir`): `pi.json`, your plugins, stores, logs, cache |
| `.pi.secrets-key-…/` | Vault keys, deliberately beside `pi/` so they stay in the volume |
| `home/` | The agents' home folder — where sessions work by default on this machine |
| `runtime/` | Short local-socket links Pi Roam needs |

## Security choices baked in

- Pi Roam listens on loopback inside its container only, and Caddy — the
  only other process in that network space — is the only way in besides the
  host-loopback ladder. Nobody can skip the HTTPS front door by dialing
  Pi Roam directly; there is no port to dial.
- The ladder is published on the host's `127.0.0.1` only, requires the same
  sign-in tokens as everything else, and exists so first sign-in never needs
  host commands or a weakened bind address.
- Pi Roam runs as a non-root user, read-only root filesystem, no Linux
  capabilities, no new privileges. It can still write where it must: the
  volume and a bounded scratch `/tmp`. Caddy runs as its image's default
  user (root in-container) with all capabilities dropped except binding
  80/443 — and its admin API is switched off, so tools inside the stack
  cannot reprogram it.
- Versions pinned (Pi Roam by exact release; Node and Caddy by version and
  digest) — upgrades happen when you change a number, not by surprise.
  System packages inside the image are the one unpinned layer.
- The compose network is stack-private by design (the ladder also answers
  inside it). Never join other services to it.
- Container logs rotate (10 MB × 3) so they cannot fill the disk. Caddy keeps
  no access log, because request paths can carry one-time links.
- The hop from Caddy to Pi Roam is plain HTTP over loopback inside the
  container's own network space — Pi Roam's documented proxy pattern. Never
  publish Pi Roam's port to "make it reachable"; that would undo this.

## Troubleshooting

- **Domain shows a refusal (403) at first** — expected until you add it under
  Settings → Public address via the ladder (see First sign-in).
- **Browser shows a refusal (403) later** — usually the address in the bar
  does not match `PI_ROAM_DOMAIN` (wrong subdomain, or a port number stuck on
  the end). Pi Roam admits only listed addresses, on purpose.
- **`Set PI_ROAM_DOMAIN in .env first`** — compose stops until the variable
  has a value in `.env`.
- **Certificate never appears / site unreachable** — check DNS points at this
  server and ports 80/443 arrive (see step 2 above); Caddy's logs say why.
  Until the certificate exists, use the ladder locally.
- **Owner link expired** — restart **both** containers; the start-up log
  line prints a fresh one:
  `docker compose restart`, then `docker compose logs pi-roam`.
- **Site dead, both containers "running"** — Caddy was stranded by a
  pi-roam-only restart (see the warning under Day to day):
  `docker compose restart`.
- **Container keeps restarting** — `docker compose logs pi-roam`: a config
  problem in `pi/pi.json` inside the volume stops the start and says why.
- **Port 8799 is already used on this machine** — set `PI_ROAM_PORT=` in
  `.env` to a free number (any except 80, 443 and 8797, which belong to
  Caddy and the ladder inside the container);
  the ladder address becomes `http://127.0.0.1:<that number>` and
  everything else follows.

## Files

| File | Purpose |
| --- | --- |
| `compose.yaml` | The stack: Pi Roam + Caddy in its network space, volumes, hardening, health checks |
| `Dockerfile` | Pi Roam image (pinned Node + pinned Pi Roam + runtime tools) |
| `entrypoint.sh` | First-start folder/seed creation; starts `pi-roam server` in the foreground on loopback |
| `Caddyfile` | Your domain → HTTPS → Pi Roam, plus the localhost ladder |
| `.env.example` | Template: copy to `.env`, then set your domain (required) + optional version/port/time-zone |
