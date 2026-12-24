# Pi Roam in Docker — production stack

Two containers: **Caddy** is the front door (your domain, automatic HTTPS) and
**Pi Roam** sits behind it on loopback, reachable from nowhere else (in the Nginx Proxy Manager variant the
forwarder also answers on the joined network — see the security warning
there).

If this machine already runs **Nginx Proxy Manager** with SSL (ports 80/443
taken), use `compose.npm.yaml` instead — your proxy becomes the front door
and there is no Caddy. See "Using Nginx Proxy Manager instead" below;
everything else in this guide (first sign-in ladder, backups, warnings)
applies the same. Everything
Pi Roam saves — including the keys that decrypt its secrets — lives in one
private Docker volume the stack creates for you. There is nothing to install,
create or `chmod` on the host; Docker does it all on first start.

One wrinkle, in plain terms: this Pi Roam release (1.11.0) only ever listens
on its own machine's loopback address, and it refuses a web address until that
address has been added inside Pi Roam itself. So the stack does two things to
make that workable, both automatically:

- Caddy — or, in the Nginx Proxy Manager variant, a tiny TCP forwarder —
  runs **inside Pi Roam's own network space**, so it can reach Pi Roam over
  loopback and pass your domain through untouched.
- A **localhost ladder** (`http://127.0.0.1:8799` on this machine only) lets
  you do the very first sign-in before your domain is added. It is bound to
  this machine's loopback, so nobody on the network can reach it — and a
  sign-in token is still required there, same as everywhere else.

## Using Nginx Proxy Manager instead (ports 80/443 already taken)

Skip Caddy entirely with the bundled variant file `compose.npm.yaml`. Your
NPM keeps doing HTTPS; Pi Roam gets one small TCP forwarder so NPM can reach
it (Pi Roam itself still only listens on its own loopback, and the same
forwarder serves the localhost first-sign-in ladder). Your data volume has
the same name as in the Caddy variant, so if you ever switch files, your Pi
Roam data carries over — but stop one variant before starting the other, and
never run both at once: stop the old one with its own file first
(`docker compose -f compose.yaml down` or `-f compose.npm.yaml down`) and
check `ps -a` shows no orphaned sidecar before starting the other.

1. **Give NPM and Pi Roam a private meeting network.** Pi Roam joins a
   Docker network so NPM can forward to it by the name `pi-roam`.
   **Do not simply reuse NPM's usual shared network**
   (`nginx-proxy-manager_default`, where every proxied app normally lives):
   anyone who can dial `pi-roam:8797` there can fake a local request and
   bypass NPM's TLS and Pi Roam's domain list (sign-in is still required,
   but why open the door?). Instead, create a small dedicated network and
   attach NPM to it:

   ```sh
   docker network create pi-roam-npm
   docker network connect pi-roam-npm <your NPM container name>
   ```

   Then set `NPM_NETWORK=pi-roam-npm` in `.env` (or in Dockhand's env
   editor). Find your NPM container's name in your Docker UI, or attach it
   in Dockhand's Networks settings. The network must exist before this
   stack starts. (Choosing NPM's shared network anyway is possible — use
   `docker network ls` to find its name and set `NPM_NETWORK` to it — but
   the warning above applies. In Dockhand, "Deploy from Git" with compose
   path `deploy/pi-roam/compose.npm.yaml` works exactly like the Caddy
   one; no domain variable is needed for this variant.)
2. **Start it:** `docker compose -f compose.npm.yaml up -d --build`
3. **Add a Proxy Host in NPM:** your domain (DNS pointing at this server, as
   usual), scheme `http`, Forward Hostname/IP `pi-roam`, Forward Port
   `8797`. On the SSL tab choose/request your certificate and turn on
   **Force SSL**. In the proxy host's Settings turn on **Websockets
   Support** — Pi Roam's live features need it. Leave "Block Common
   Exploits" off until first sign-in works; after that, turn it back on and
   check your domain still loads — if Pi Roam breaks with it on, leave it off.
4. **First sign-in** is unchanged: use the ladder steps below
   (`http://127.0.0.1:8799` on this machine, or through an SSH tunnel),
   then add your domain in **Settings → Public address**. Until you do, your
   domain through NPM shows Pi Roam's refusal (403) — expected. After that,
   `https://your-domain` through NPM is your everyday address.

Two notes: NPM adds `X-Forwarded-*` headers, which is fine — Pi Roam admits
the domain path by your listed domain and treats it as the https origin; the
raw-TCP forwarder adds no such headers, which is what the ladder needs. And
keep the joined network dedicated to NPM + Pi Roam: the forwarder answers
there, so **any container that can dial `pi-roam:8797` directly can fake the
ladder's local request** (a loopback Host header) and bypass NPM's TLS and
Pi Roam's domain list. It still needs a sign-in or owner/invite link token
for anything useful — treat those links as secrets — but do not hand that
dial tone to every app on a shared network.

## Before the first start (one-time)

*(Caddy variant steps. In the Nginx Proxy Manager variant, follow the
section above instead — your DNS, SSL and ports 80/443 are NPM's job.)*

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
1.11.0) and starts both containers (in the Nginx Proxy Manager variant, add
`-f compose.npm.yaml`). They come back after reboots on their own.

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

*(Commands below are written for the Caddy variant. In the Nginx Proxy
Manager variant, use `docker compose -f compose.npm.yaml …` in place of
every `docker compose …` — using the wrong file restarts Pi Roam without
its forwarder and strands it.)*

| Job | How |
| --- | --- |
| Status | `docker compose ps` / `docker compose exec pi-roam pi-roam status --dir /data/pi` |
| Logs | `docker compose logs -f pi-roam` (also has the owner link — keep private) |
| Restart | `docker compose restart` — **always both containers, never pi-roam alone** (see warning below) |
| Stop | `docker compose down` (data stays in the volumes) |
| Update | Set `PI_ROAM_VERSION=` in `.env` to the new exact release, back up first (below), then `docker compose up -d --build` |
| Roll back | Set `PI_ROAM_VERSION=` back to the previous release and rebuild. Check the release notes first: a newer Pi may have written data an older one cannot read — restore from backup if so. |

> ⚠️ **Never restart (or let crash-restart) `pi-roam` on its own.** Caddy (or the forwarder, in the Nginx Proxy Manager
> variant) lives inside Pi Roam's network space; if Pi Roam's container restarts
> alone, it gets a new network space and Caddy/the forwarder is stranded in the old one —
> both containers look "running" while the site is dead. `docker compose
> restart` (both) is the safe move — always restart **both together** with the variant's own
> file (`docker compose -f compose.npm.yaml restart` in the NPM variant),
> even after a crash. A plain `up -d` is not enough: if Docker already
> restarted pi-roam alone, the configuration looks converged and the
> stranded sidecar is never recreated.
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

In the Caddy variant, also back up (or accept re-issuing) the Caddy volumes `pi_roam_caddy_data` /
`pi_roam_caddy_config`: they hold the certificate authority account and your
certificates. Losing them only means Caddy fetches a fresh certificate —
backing them up too avoids Let's Encrypt's duplicate-certificate limits if
restores happen often.

In the Nginx Proxy Manager variant there are no Caddy volumes; your
certificates live in NPM's own volumes — back those up with NPM, as usual.

## What's in the volume (`pi_roam_data` mounted at `/data`)

| Path | What |
| --- | --- |
| `pi/` | Pi Roam itself (`--dir`): `pi.json`, your plugins, stores, logs, cache |
| `.pi.secrets-key-…/` | Vault keys, deliberately beside `pi/` so they stay in the volume |
| `home/` | The agents' home folder — where sessions work by default on this machine |
| `runtime/` | Short local-socket links Pi Roam needs |

## Security choices baked in

- Pi Roam listens on loopback inside its container only, and Caddy — or
  the raw-TCP forwarder in the Nginx Proxy Manager variant — the only
  other process in that network space, is the only way in besides the
  host-loopback ladder (which that same forwarder serves). **Plain warning
  for the NPM variant:** the forwarder also answers on the joined network
  (port 8797), and anyone who can dial it directly can forge Pi Roam's
  local admission with a loopback Host header — skipping NPM's TLS and
  the domain list entirely. Data routes still need a sign-in token, and
  owner/invite links are secret tokens in the URL (treat them so), and
  local requests' cookies lack the Secure flag — but the real protection
  there is keeping that joined network dedicated to NPM + Pi Roam (step 1
  of the NPM section), so the only other thing that can dial it is NPM
  itself. In the Caddy variant there is no such dialable port: the ladder
  answers only inside the stack-private network and on the host loopback. Nobody can skip the HTTPS front door by dialing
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
- Versions pinned (Pi Roam by exact release; Node, Caddy and the NPM
  variant's socat forwarder by version and digest) — upgrades happen when
  you change a number, not by surprise.
  System packages inside the image are the one unpinned layer.
- In the Caddy variant the compose network is stack-private by design
  (the ladder also answers inside it) — never join other services to it.
  In the Nginx Proxy Manager variant Pi Roam joins NPM's network on
  purpose, so NPM can reach the forwarder. Keep it dedicated (NPM +
  Pi Roam only) if you can: as explained above, dialing it can forge
  local admission, sign-in tokens notwithstanding.
- Container logs rotate (10 MB × 3) so they cannot fill the disk. The Caddy
  variant keeps no access log, because request paths can carry one-time
  links. In the NPM variant, NPM's own access log can record the same
  paths (owner/invite links used via your domain) — treat NPM logs as
  sensitive, or turn off its access log for this proxy host in NPM's
  advanced config.
- The hop from the front door to Pi Roam stays inside the container's own
  network space, over loopback: plain HTTP from Caddy (Pi Roam's
  documented proxy pattern), or raw TCP from the NPM-variant forwarder,
  which passes headers untouched. Never
  publish Pi Roam's port to "make it reachable"; that would undo this.

## Troubleshooting

- **Domain shows a refusal (403) at first** — expected until you add it under
  Settings → Public address via the ladder (see First sign-in).
- **Browser shows a refusal (403) later** — usually the address in the bar
  does not match `PI_ROAM_DOMAIN` (wrong subdomain, or a port number stuck on
  the end). Pi Roam admits only listed addresses, on purpose.
- **`Set PI_ROAM_DOMAIN in .env first`** — compose stops until the variable
  has a value in `.env`. (Caddy variant only — the Nginx Proxy Manager
  variant needs no domain here.)
- **Certificate never appears / site unreachable (Caddy variant)** — check DNS points at this
  server and ports 80/443 arrive (see step 2 above); Caddy's logs say why.
  Until the certificate exists, use the ladder locally.
- **Owner link expired** — restart **both** containers; the start-up log
  line prints a fresh one:
  `docker compose restart`, then `docker compose logs pi-roam` (add `-f compose.npm.yaml` in the NPM variant).
- **Site dead, both containers "running"** — Caddy/the forwarder was
  stranded by a pi-roam-only restart (see the warning under Day to day):
  `docker compose restart` (both, with the variant's own `-f` file).
- **Pi Roam healthy but NPM says 502 (NPM variant)** — suspect the
  forwarder, not Pi Roam: restart both together and confirm NPM forwards
  to `pi-roam:8797` over the same dedicated network (`NPM_NETWORK`). On
  IPv6-enabled Docker networks NPM may also resolve `pi-roam` to an IPv6
  address the IPv4-only forwarder does not answer — if 502 persists after
  a both-restart, check that resolution.
- **NPM shows 502 Bad Gateway** — Pi Roam is not reachable through the
  forwarder: check both containers are running (restart both together, see
  the warning under Day to day), that NPM forwards to host `pi-roam` port
  `8797`, and that both sit on the same NPM network (`NPM_NETWORK` correct).
- **Domain through NPM still refused (403) after adding it** — the address in
  Settings → Public address must match exactly the domain name NPM receives
  (same spelling, no port number on the end).
- **Live updates broken through NPM** — turn on **Websockets Support** on the
  NPM proxy host for this domain.
- **Container keeps restarting** — `docker compose logs pi-roam`: a config
  problem in `pi/pi.json` inside the volume stops the start and says why.
- **Port 8799 is already used on this machine** — set `PI_ROAM_PORT=` in
  `.env` to a free number (any except 80 and 443, which belong to the
  proxy, and 8797, the forwarder/ladder port inside the container);
  the ladder address becomes `http://127.0.0.1:<that number>` and
  everything else follows.

## Files

| File | Purpose |
| --- | --- |
| `compose.yaml` | Default stack: Pi Roam + Caddy in its network space, volumes, hardening, health checks |
| `compose.npm.yaml` | Nginx Proxy Manager variant: Pi Roam + TCP forwarder on NPM's network — no Caddy, no 80/443 |
| `Dockerfile` | Pi Roam image (pinned Node + pinned Pi Roam + runtime tools) |
| `entrypoint.sh` | First-start folder/seed creation; starts `pi-roam server` in the foreground on loopback |
| `Caddyfile` | Your domain → HTTPS → Pi Roam, plus the localhost ladder |
| `.env.example` | Template: copy to `.env`; Caddy variant needs your domain, NPM variant may need `NPM_NETWORK`, plus optional version/port/time-zone |
