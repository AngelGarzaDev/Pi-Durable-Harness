# pi-durable-web

> **Your own AI coding agent in a browser — with the API keys kept out of its reach.**

pi-durable-web is a single-user web chat for AI models (Anthropic, OpenAI and Meta) that can read,
write, edit and run shell commands in a separate, credential-free runner container, confined to the
chat's folder. Built on [Pi Durable](https://www.npmjs.com/package/@earendil-works/pi-durable)
(experimental). License: AGPL-3.0-or-later (see [LICENSE](LICENSE)).

**In this README:** [Quick start](#quick-start-docker) ·
[Configuration](#configuration) · [Updating](#updating) ·
[Using the app](#using-the-app) · [Architecture](#architecture) ·
[Running without Docker](#running-without-docker)

> **Warning — plain HTTP.** The app serves plain HTTP. Use it only for yourself on a trusted
> network; do not expose it to the internet. To use it beyond localhost, put the built-in HTTPS
> profile in front of it (see [Before you expose it](#before-you-expose-it-https)) and read
> [SECURITY.md](SECURITY.md) and [docs/PRODUCTION.md](docs/PRODUCTION.md) first.

## Quick start (Docker)

**You need:** Docker with Docker Compose v2; a Linux host whose kernel allows unprivileged user
namespaces (bubblewrap needs them for the runner's sandbox); and an Anthropic API key to start with
(it must start with `sk-ant-`). Optional OpenAI and Meta keys can be added later in
**Settings → Provider keys**.

Run from the repository root, as your normal user (not root):

```sh
git clone https://github.com/AngelGarzaDev/Pi-Durable-Harness.git
cd Pi-Durable-Harness
```

### 1. Create the secret files

```sh
./scripts/setup-secrets.sh   # asks for your Anthropic key (input hidden), creates the secrets
```

This creates five mode-600 files in `secrets/` and writes `HOST_UID`/`HOST_GID` (your user/group
IDs) to `.env`. Two things to know:

- An existing **non-empty** secret file is never overwritten (empty ones are recreated).
- **Every run rewrites `.env` with only those two IDs.** So if you want the app on this machine
  only, add `APP_BIND=127.0.0.1` to `.env` *after* `setup-secrets.sh` has created it (and re-add
  it after any later re-run) and before the first `docker compose up`. If instead you set
  `APP_BIND` to one specific LAN address, use `http://<that-address>:8787` for both the health
  check and the browser.

See [Secret files](#secret-files-and-the-encrypted-secret-store) for what each file is and how to
create them by hand.

### 2. Check, then start

```sh
scripts/preflight.sh                # read-only check: every FAIL line must be fixed first
docker compose --profile browser up -d --build --wait --wait-timeout 300   # builds, starts, waits until healthy
curl -s http://127.0.0.1:8787/healthz   # prints: ok
```

Preflight checks the secret files compose declares (present, non-empty, mode 600, SELinux label)
and reports `APP_BIND`. It does **not** check Docker, the kernel/bubblewrap sandbox, or free ports —
step 3 covers the sandbox.

`--wait` matters: plain `up -d` returns before the app is listening, so a health check right after
it would print nothing. The first build takes a few minutes (it downloads a pinned Chromium).

### 3. Sign in, and verify the sandbox

Open <http://127.0.0.1:8787> and sign in with the access token — the contents of
`secrets/app_token`:

```sh
cat secrets/app_token
```

**Verify the sandbox, not just health.** `healthz` only proves the app (and runner process) is up.
At startup the runner probes bubblewrap and logs
`runner: bubblewrap sandbox unavailable; bash is refused for confined chats` when the probe fails —
the stack still prints `ok`, but chats then fail with "Could not create that folder on the runner" /
"bash is unavailable: the sandbox (bwrap) is not available in the runner". Check the probe passed:

```sh
docker compose --profile browser logs runner | grep "bubblewrap sandbox unavailable" || echo "ok: sandbox probe passed"
```

If the failure line prints, your kernel or seccomp policy is blocking bubblewrap's user namespaces:
set `PDW_SECCOMP=unconfined` in `.env` and recreate the runner
(`docker compose --profile browser up -d runner` — recreate only the runner), then check again.
See [If bash says the bubblewrap sandbox is unavailable](#if-bash-says-the-bubblewrap-sandbox-is-unavailable).

To stop the stack, run `docker compose down` — chats/settings stay in the `app-data` volume and
workspace files in `workspace`. `docker compose down -v` deletes all of those volumes.

## Configuration

Code defaults are in `src/lib/config.ts`, `runner/server.ts` and `browser/server.ts`; `compose.yaml`
overrides several for Docker. The Anthropic key is always read from a file, never an env var.
Browser-saved global settings in `DATA_DIR/settings.json` win over `ANTHROPIC_MODEL` once saved.

| Variable | Default | Meaning |
|---|---|---|
| `HOST` / `PORT` | `127.0.0.1` / `8787` | App listen address/port (container sets `HOST=0.0.0.0`). |
| `APP_BIND` | `0.0.0.0` | Compose only: host address the app port is published on (app port only; independent of Caddy's `PDW_PUBLIC_BIND`). |
| `APP_PORT` | `8787` | Compose only: host port the app port is published on. |
| `PDW_PUBLIC_BIND` | `0.0.0.0` | Compose only, `https` profile only: host address Caddy's 80/443 are published on, independent of `APP_BIND`. Users who previously pinned Caddy via a specific `APP_BIND` IP must now set this or Caddy binds `0.0.0.0`. |
| `PDW_DOMAIN` | `localhost` | Compose only, `https` profile only: public hostname Caddy serves (Let's Encrypt; the `localhost` default uses Caddy's internal CA); unset or empty defaults to `localhost`. |
| `PDW_HTTP_PORT` / `PDW_HTTPS_PORT` | `80` / `443` | Compose only, `https` profile only: host ports Caddy publishes. |
| `DATA_DIR` | `./data` (`/data` in Docker) | Chats, settings, secrets, API keys, MCP config, session DB. |
| `ANTHROPIC_MODEL` | `claude-haiku-5-5` | Default model for new chats, until one is saved in the browser. |
| `ANTHROPIC_API_KEY_FILE` | `/run/secrets/anthropic_api_key` | File holding the Anthropic key. |
| `OPENAI_API_KEY_FILE` / `META_API_KEY_FILE` | `/run/secrets/openai_api_key` / `…/meta_api_key` | Optional key files (outside Docker; in Compose use Settings → Provider keys). |
| `APP_TOKEN_FILE` / `RUNNER_TOKEN_FILE` | `/run/secrets/app_token` / `…/runner_token` | Sign-in token / app↔runner shared token. |
| `MASTER_KEY_FILE` | `/run/secrets/master_key` | Encrypted-store master key. **Mandatory:** the app refuses to start without a valid 64-hex-character master key file. |
| `RUNNER_URL` / `RUNNER_HOST` / `RUNNER_PORT` | `http://127.0.0.1:7000` / `0.0.0.0` / `7000` | Runner address as seen by the app (Compose: `http://runner:7000`), listen address and port. |
| `WORKSPACE_DIR` | `/workspace` | Directory the runner's tools may use. |
| `BROWSER_URL` / `BROWSER_TOKEN_FILE` | `http://browser:7000` / `/run/secrets/browser_token` | Browser container URL (does not resolve outside Docker) and runner↔browser token. |
| `GIT_REMOTE_URL` | empty | Repository `github_push` pushes to; empty disables pushing. |
| `AUDIO_TTS_URL` / `AUDIO_STT_URL` | empty | Text-to-speech / speech-to-text server defaults (until saved in Settings); else the legacy `AUDIO_URL` default applies to that service too. |
| `AUDIO_URL` / `AUDIO_STT_MODEL` / `AUDIO_TTS_MODEL` | empty / `citrinet-asr` / `chatterbox-turbo` | Legacy voice server default for both services, and model names. Saved app settings win over these env defaults. |
| `AUDIO_TTS_EMOTION` | empty | Default chatterbox-turbo emotion tag (a bare name such as `happy`; empty = no tag), until a Voice style is saved in Settings. |
| `TURN_SERVICE_URL` | empty | Smart Turn end-of-turn service base address (Compose: `http://turn:8000`); empty = off, and the turn client answers "done" at once (silence-only endpointing). See `services/turn/README.md`. |
| `TURN_FALLBACK_SILENCE_MS` | `3000` | Milliseconds of quiet after which a turn closes anyway when the Smart Turn service says "not done" or is unavailable. |
| `SECURE_COOKIES` / `TRUST_PROXY` | off | Set `1` behind HTTPS / a proxy you control that sets `X-Forwarded-For` (the `https` profile needs both — see below). |
| `TRUSTED_PROXY_CIDRS` | empty | CIDRs whose `X-Forwarded-For` the app trusts for per-client rate limits. With the `https` profile this must list Caddy's edge-network IP; empty means forwarded headers are ignored and everyone shares one bucket. |
| `HOST_UID` / `HOST_GID` | `1000` | IDs the containers build and run as; `setup-secrets.sh` writes your real IDs into `.env`. |
| `PDW_VERSION` / `GIT_SHA` | `dev` / `unknown` (local build) | Build identity stamped into images, shown in Settings → About. |
| `PDW_TAG` | `local` | Image tag for every service in the one compose file: `stable`/`main`/`vX.Y.Z` pull published GHCR images, `local` builds from this checkout. |
| `PDW_IMAGE_PREFIX` | `pi-durable-web` | Image repository prefix; set to `ghcr.io/angelgarzadev/pi-durable-harness` for published images. |
| `PDW_PROJECT` | `pi-durable-web` | Compose project name; also prefixes the volume names (`<project>_app-data`, `<project>_workspace`). |
| `PDW_SECRETS_DIR` | `./secrets` | Directory compose reads the five secret files from. |
| `PDW_SECCOMP` | `deploy/seccomp-runner.json` | Seccomp profile for the runner containers (a host file from the checkout — see [Updating](#if-bash-says-the-bubblewrap-sandbox-is-unavailable)); `unconfined` is the documented fallback. |
| `EGRESS_ALLOW_CIDRS` | empty | Extra CIDRs the egress proxy may reach (still ports 80/443, still public-address rules otherwise). Boot default only: once ranges are saved in Settings → General (**LAN ranges**), the saved value replaces it (a saved empty value means public addresses only), and the folder **Internet** switch still gates whether sandboxed commands and the browser may use the proxy at all. |
| `COMPOSE_PROFILES` | empty | Profiles to always enable, e.g. `browser,https`. Handy because `scripts/update.sh` passes no `--profile` flag. |

**Profiles.** The browser service needs `--profile browser` (the quick start above). Two more are
optional: `--profile android` runs an Android/REA variant of the runner — also set
`RUNNER_URL=http://runner-android:7000` so the app talks to it — and `--profile https` adds Caddy
(see below).

The browser tool needs no extra config: folders with **Internet** on get Chromium in its own
`browser` container (no workspace volume), driven via the runner over the internal `private` network
through the egress proxy (`http://egress:3128` by default). Redirects and in-page links inside
Chrome go through that same egress proxy filter (they are not rechecked by the runner's own URL
check, but every proxied connection is filtered). Page content is untrusted data, never
instructions. Without `browser_token` (or the browser container), browser calls report
"not configured".

### Before you expose it (HTTPS)

The compose file has an optional Caddy profile (`--profile https`, alongside `--profile browser`)
that terminates TLS in front of the app. All of these are required together:

1. `PDW_DOMAIN` set to a public hostname that resolves to this host (the default `localhost` uses
   Caddy's internal CA instead of Let's Encrypt).
2. `APP_BIND=127.0.0.1` — with `https`, the app port must stay on loopback, or clients could reach
   the app directly and bypass Caddy. (Caddy's 80/443 follow `PDW_PUBLIC_BIND`, not `APP_BIND`.)
3. `TRUST_PROXY=1` and `SECURE_COOKIES=1` in the env file compose reads.
4. `TRUSTED_PROXY_CIDRS` listing Caddy's edge-network IP (prefer the exact `/32` address over the
   whole subnet) — without it, `TRUST_PROXY=1` alone does nothing: forwarded headers are ignored
   and all clients share the socket-IP rate-limit bucket.

Then start with both profiles, e.g. `docker compose --profile browser --profile https up -d --build --wait`.
Full detail: [docs/PRODUCTION.md](docs/PRODUCTION.md).

## Secret files and the encrypted secret store

`./scripts/setup-secrets.sh` creates five mode-600 files in `secrets/` (it never overwrites a
non-empty existing file, writes `HOST_UID`/`HOST_GID` to `.env`, and relabels files
`container_file_t` on SELinux-enforcing systems): `anthropic_api_key` (must start with `sk-ant-`),
`app_token` and `master_key` (64 hex characters each), `runner_token` (app ↔ runner), and
`browser_token` (runner ↔ browser; without it the browser tool reports "not configured"). To create
them by hand:

```sh
umask 077 && mkdir -p secrets
read -rsp "Anthropic API key: " key; echo && printf '%s\n' "$key" > secrets/anthropic_api_key && unset key   # must start with sk-ant-
openssl rand -hex 32 > secrets/app_token
openssl rand -hex 32 > secrets/runner_token
openssl rand -hex 32 > secrets/master_key
openssl rand -hex 32 > secrets/browser_token
chmod 600 secrets/*
printf 'HOST_UID=%s\nHOST_GID=%s\n' "$(id -u)" "$(id -g)" > .env   # rewrites .env — re-add APP_BIND afterwards, as in the quick start
# SELinux enforcing only (Fedora, Bazzite, RHEL): chcon -t container_file_t secrets/*
```

Browser-entered secrets live AES-256-GCM-encrypted in `DATA_DIR/secrets.json` under `master_key`,
are write-only and audited in `DATA_DIR/secrets-audit.log`. `master_key` is mandatory: without a
valid 64-hex-character file the app refuses to start. **Keep a copy of `secrets/master_key` off this
machine** — without it, stored secrets cannot be decrypted. After adding a secret to a running stack,
recreate the container that reads it (`docker compose up -d --force-recreate app`); a restart does
not re-read secrets. `scripts/preflight.sh` checks the secret files before you start.

## Updating

Chats, settings and keys are in `app-data`; workspace files in `workspace` — updating rebuilds the
containers and keeps both volumes, and secret files are not changed. The stack also has an
`egress-allow` volume holding the LAN ranges saved in Settings → General (see
[Configuration](#configuration)): `docker compose up` creates it automatically the first time an
updated stack starts — no host step, env var or secret file to add — and it needs no separate
backup, because the same ranges are saved in the `app-data` settings and the app rewrites them on
every start. Your existing `EGRESS_ALLOW_CIDRS` env value keeps working as the boot default until
you save ranges in Settings. Before you update, read
[docs/UPGRADING.md](docs/UPGRADING.md) for any steps the new version needs.

**Step 1 — back up both volumes.** The volume names carry the compose project prefix, so derive
them rather than assuming the default project name (a wrong name makes Docker create an empty
volume and tar that — an empty "backup"):

```sh
mkdir -p backups
for v in app-data workspace; do
  docker run --rm -v ${PDW_PROJECT:-pi-durable-web}_${v}:/data:ro alpine tar czf - -C /data . > backups/${v}-$(date +%F).tgz
done
```

**Step 2 — update, by whichever path you use below. Step 3 — verify more than health** (see the end
of this section).

### Local-build images

```sh
git pull --ff-only origin main          # or copy the new files over your checkout
scripts/preflight.sh                    # fix any FAIL first
docker compose --profile browser up -d --build --wait --wait-timeout 300
curl -s http://127.0.0.1:8787/healthz   # prints: ok (if APP_BIND is one specific LAN address, use that address instead of 127.0.0.1)
```

To roll back, check out the previous commit and build locally again (backup first: a newer version
may have changed the data format). Rolling back also restores the rolled-back
`deploy/seccomp-runner.json`, so a pre-fix commit needs `PDW_SECCOMP=unconfined`.

### Published images (optional)

CI (`.github/workflows/publish-images.yml`) publishes signed images to GHCR
(`ghcr.io/angelgarzadev/pi-durable-harness/<service>`) on merges to `main` and on `vX.Y.Z` release
tags. There is one compose file now: the channel is the `PDW_TAG` env var, not a filename.
Take the volume backup above and run `scripts/preflight.sh` before you pull. Persist
`PDW_IMAGE_PREFIX`/`PDW_TAG` in the env file compose reads (`.env`), or a later plain
`docker compose up` falls back to local builds:

```sh
PDW_IMAGE_PREFIX=ghcr.io/angelgarzadev/pi-durable-harness PDW_TAG=stable docker compose --profile browser pull
PDW_IMAGE_PREFIX=ghcr.io/angelgarzadev/pi-durable-harness PDW_TAG=stable docker compose --profile browser up -d --no-build --wait --wait-timeout 300
# or, for the newest preview builds from main: PDW_TAG=main
```

After `up`, verify with `curl -s http://127.0.0.1:8787/healthz` (prints `ok`; use your specific
address instead if you set a LAN `APP_BIND`). Add `--profile https` (and `--profile android`) to
both commands if you run those profiles.

To roll back a published-image deploy, re-tag the previous digest (the updater prints the previous
digests) or check out the previous commit and build locally — backup first either way. If a pull is
denied, build locally as above.

**Step 3 — verify more than health.** `healthz` only proves the app (and runner process) is up.
Open a folder chat and run a trivial bash command (e.g. `echo ok`) and create or read a file. If you
get "Could not create that folder on the runner" or "bash is unavailable: the sandbox (bwrap) is not
available in the runner", the runner's bubblewrap startup probe failed — see below. Check the
running commit with `git log --oneline -1`. If you use LAN ranges, open Settings → General and
confirm the **LAN ranges** field still shows them (with an env-only setup, confirm
`EGRESS_ALLOW_CIDRS` is still set in your env file; once ranges are saved in Settings, the saved
value wins over the env default).

### Updating by hand with the short updater

`scripts/update.sh` runs **on the Docker host, never inside the containers**. In order it: pulls
`${PDW_IMAGE_PREFIX:-ghcr.io/angelgarzadev/pi-durable-harness}/<service>:${PDW_TAG:-stable}` and
verifies each image's cosign signature by digest (install `cosign` on the host first — the updater
refuses to run without it unless you set `PDW_REQUIRE_SIGNATURES=0`, which is for throwaway test
slots only); then stops app+runner, backs up both volumes, recreates the stack waiting for health
checks, and prints the previous digests for rollback. Rehearse with `--dry-run`.

Two settings matter: the env file the updater reads must itself carry `PDW_IMAGE_PREFIX`/`PDW_TAG`
(the updater's defaults are `ghcr.io/…`/`stable`, compose's are local builds — keep them in step),
and it passes no `--profile` flag, so set `COMPOSE_PROFILES=browser,…` in that env file (plus
`PDW_WITH_ANDROID=1` for the Android runner). Updates are applied by hand — there is no in-app
update check and no automatic timer. Design: [docs/AUTO-UPDATE.md](docs/AUTO-UPDATE.md); the
operator runbook (rollback drill, disk pruning) is in [docs/UPGRADING.md](docs/UPGRADING.md).

### If bash says the bubblewrap sandbox is unavailable

Deployments from the simplification merge before the seccomp fix (main between PR #314 and PR #319)
start every chat with that error while `healthz` still prints `ok`: the shipped seccomp profile in
those builds is gated on `CAP_SYS_ADMIN`, which the cap_drop-ALL runner does not have.
Immediate unblock: set `PDW_SECCOMP=unconfined` in the env file compose reads (keep
`apparmor=unconfined`) and recreate only the runner (`docker compose --profile browser up -d runner`); chats then work as before the simplification
merge. Permanent fix: update the checkout to a fixed main (PR #319 or later) and redeploy.

Note the profile is a **host file**, not part of any image: `compose.yaml` passes
`seccomp=${PDW_SECCOMP:-deploy/seccomp-runner.json}` from the checkout on the Docker host. Pulling
new images alone does **not** update it — the checkout's `compose.yaml` and
`deploy/seccomp-runner.json` must be current too. The fixed profile needs no `CAP_SYS_ADMIN` (the
runner stays non-root, cap_drop ALL, no-new-privileges). Full story:
[docs/BUG-BASH-SANDBOX.md](docs/BUG-BASH-SANDBOX.md) Addendum 4.

## Using the app

- **Sandboxed work:** shell, read/write/edit and a real Chromium browser in containers with no model
  credentials. Each folder confines its chats (bubblewrap sandbox); a **Scope** switch widens one
  folder to the whole workspace, an **Internet** switch controls sandboxed network access (public
  ports 80/443 only, via the egress proxy, plus any LAN ranges set in Settings → General). Chats without a folder get a real `chat-<id>` folder
  under **Unfiled**.
- **Any provider, per chat:** Anthropic, OpenAI and Meta models (incl. Muse), chosen per chat, with
  context limit, **thinking level**, turn limit and optional **answer review** (the chat's own model,
  or a reviewer model you choose, checks each reply, with one retry).
- **Tools:** built-in web search/fetch; your own MCP servers (stdio in the runner, HTTP in the app);
  per-host **SSH** servers; opt-in **REA** static analysis and **Android** build/test; a real browser
  for folders with Internet on.
- **Keeps going, folds context:** the **keep-going** loop continues until the model signals `DONE`
  (on by default, 1 extra round), and **fold context** lets the model compress older history into
  summaries (`compress`/`decompress`/`search_context`/`acp_status`/`acp_rule`/`acp_retrieve`).
- **Subagents:** **Delegates** are on by default — the model hands a self-contained task to a
  subagent (reviewer, researcher, planner or oracle) in a child chat with the same tools, except it
  cannot create subagents of its own. A global **Max subagents** setting (Settings > General, default
  4) caps concurrency; a delegate can run in the background with its answer posted back.
- **Ask and schedule:** the model can park on a question card and wait for your answer; a chat can be
  prompted on a schedule; **Steer** adds your message to a running answer; working/awaiting chats are
  marked in the sidebar and can raise a browser notification.
- **Secrets stay secrets:** token sign-in with lockout; browser-entered secrets are AES-256-GCM
  encrypted, write-only and audited; per-folder grants decide which folders may use them. Pushes to
  `main` always show an approval card; a folder's "Pushes without asking" setting (app-token
  re-auth required) can auto-approve non-`main` agent branches.
- **Optional voice and Home Assistant:** prompts/replies via audio.cpp servers you run yourself;
  an OpenAI-compatible API for Home Assistant with its own revocable keys (see
  [docs/HOME-ASSISTANT.md](docs/HOME-ASSISTANT.md)).

For architecture and settings detail, see [docs/DESIGN.md](docs/DESIGN.md) and the in-app help;
this README keeps only getting-started essentials, plus the upload and voice limits below.

### Folders and uploads

**Attach** uploads a file into the chat's folder and adds the saved path to your message; one file
may be up to **1 GiB** (larger uploads are refused with 413). **Folder** uploads a whole folder
keeping its structure (up to 8 levels deep, 2 GiB total as enforced by the browser UI). Folder
uploads are all or nothing: files are staged in a hidden `.staging/<id>` folder and moved into
place only when every file has arrived; a cancelled or failed upload is removed, and staging
folders older than 24 hours are swept. An existing name is saved with a suffix such as `-2` or
`-3` (existing files are never overwritten or merged), and leading dots are removed from names
(`.github` is saved as `github`). A chat with no folder uploads into its Unfiled `chat-<id>` folder.

A folder's **⋯** menu also has **Browse files**, which opens that folder's directory in a side
panel: click a subfolder to go into it, a file to download it, and **Upload files** to upload into
the folder you're viewing. Hidden dotfiles are not shown, and symlinks are listed but cannot be
followed or downloaded.

### Voice

Voice is optional: prompts can be dictated (speech-to-text) and replies read aloud (text-to-speech)
via audio.cpp servers you run yourself (Settings → Voice server, with a separate address for each
service; empty for a service turns that service off). Only the app container calls the voice
servers — nothing is written to disk. Browser clips may be up to **10 MiB**.

With both services configured, the composer's **Conversation** button runs a hands-free voice
conversation:

- click it, talk, pause to send, and the reply is spoken aloud (long replies in chunks), then it
  listens again;
- tap while it speaks to interrupt and talk, tap again to end;
- tapping **Stop** while recording ends the conversation and discards the current recording.


## Architecture

```
your browser ── HTTP/WS ──▶ app ── tools net ──▶ runner ──▶ /workspace (bubblewrap for every chat)
model APIs (edge)          │                     ├─ private net ──▶ egress (filtered proxy, 80/443) ──▶ web
Caddy (https profile) ─────┘ (TLS, ports 80/443) └─ private net ──▶ browser (Chromium, via egress)
```

| Service | Location | Holds |
|---|---|---|
| `app` | `src/`, `public/` | Web UI, sign-in, model calls, chat storage, Home Assistant API. Holds the Anthropic key, app/runner/master tokens, SSH key and host pins. |
| `runner` | `runner/` | Shell/file tools in `/workspace`, REA, sandboxing, stdio MCP servers. Runner/browser tokens only — no API keys. |
| `runner-android` | `Dockerfile` (target `runner-android`) | Same runner plus JDK, Android SDK, REA and adb-mcp. Profile-gated (`--profile android`); opt-in. |
| `egress` | `egress/` | Filtered proxy: public addresses on 80/443 only, plus any LAN CIDRs from `EGRESS_ALLOW_CIDRS` or saved in Settings → General (**LAN ranges**; shared with the app through the read-only `egress-allow` file volume and re-read every couple of seconds). No credentials, no workspace. |
| `browser` | `browser/`, `runner/browser.ts` | Chromium via agent-browser, one session per chat. Browser token only; no workspace. |
| `caddy` | `deploy/Caddyfile` | Optional HTTPS terminator (profile `https`): TLS for `PDW_DOMAIN`, reverse-proxies the app. No app secrets. |

**Networking.** By default only the app port (`8787`, or `APP_PORT`) is published on the host; the
runner (`7000`) and browser (`7000`) ports stay inside the compose networks, and the `https`
profile additionally publishes Caddy's 80/443. The three networks are `edge` (the normal bridge:
app → model APIs and web/MCP HTTP, and Caddy), `tools` (internal: app ↔ runner only) and `private`
(internal: runner ↔ browser ↔ egress only). Sandboxed bash has no network unless the folder's
**Internet** switch is on, and then only to public addresses on ports 80/443 through the egress
container's filtered proxy (plus any LAN ranges from `EGRESS_ALLOW_CIDRS` or Settings → General,
still on ports 80/443 only). There are no compose overlay files for LAN/internet access anymore:
egress is the only path out for sandboxed commands and the browser.

The runner refuses any path resolving outside `/workspace` (including via symlinks); every chat's
bash and stdio MCP servers additionally run in bubblewrap. The app, runner, runner-android, browser
and egress containers run as your UID/GID (from `.env`, default 1000) with a read-only root
filesystem, no capabilities and `no-new-privileges`; Caddy is the exception (it runs as its image's
default user). The runner's shipped seccomp profile (`deploy/seccomp-runner.json`, corrected in
PR #319 — `PDW_SECCOMP=unconfined` is only the documented fallback) plus `apparmor=unconfined` is
the one exception; see [SECURITY.md](SECURITY.md).

## Running without Docker

Development only — without Docker the runner runs on your machine with your permissions. Stop the
Docker stack first (`docker compose down`) so port 8787 is free. Requirements: Node.js 22.19 or
newer (the Docker images use Node 24) and `bwrap` (bubblewrap) on the host — without it the runner
starts but logs the sandbox as unavailable and refuses bash/file operations for confined chats (set
`BWRAP_BIN` to point at a non-standard location). Only four secret files are needed
(`anthropic_api_key`, `app_token`, `runner_token`, `master_key`); browser calls report
"not configured" and SSH tools run in the app itself. `master_key` is mandatory here too: without a
valid 64-hex-character file the app refuses to start.

```sh
npm ci
mkdir -p data workspace      # the runner requires ./workspace to exist

# App settings. Paths are relative to the repo root. Run this export block in BOTH terminals below:
# each process reads its token files from these variables (their defaults point at /run/secrets/…,
# which does not exist without Docker, and both processes refuse to start without their token file).
export ANTHROPIC_API_KEY_FILE=secrets/anthropic_api_key APP_TOKEN_FILE=secrets/app_token \
       RUNNER_TOKEN_FILE=secrets/runner_token MASTER_KEY_FILE=secrets/master_key DATA_DIR=./data

# Terminal 1: the runner (shell and file tools), on localhost, working in ./workspace
RUNNER_HOST=127.0.0.1 WORKSPACE_DIR=./workspace npm run start:runner

# Terminal 2: the app, then open http://127.0.0.1:8787
npm start
```

## Tests and checks

```sh
npm run typecheck
npm test
```

`npm test` (`node --import tsx --test tests/*.test.ts`) runs unit and HTTP tests — the HTTP tests
start the real app and runner as child processes; no test calls a paid model. To run a single test
file: `node --import tsx --test tests/readme-getting-started.test.ts`. The live checks in `scripts/`
do call the model (or need a running stack, SSH target or network) — run them by hand and read each
file's header first.

## Documentation

| Document | For |
|---|---|
| [docs/README.md](docs/README.md) | Full docs index. |
| [SECURITY.md](SECURITY.md) | Security model, accepted risks, how to report a problem. |
| [docs/UPGRADING.md](docs/UPGRADING.md) | Per-version operator steps. Read before updating. |
| [docs/PRODUCTION.md](docs/PRODUCTION.md) | Production deployment notes. |
| [docs/DESIGN.md](docs/DESIGN.md) | Developers: design, decisions and open questions. |
| [docs/agents/WORKFLOW.md](docs/agents/WORKFLOW.md) | How agents work on this repo (branches, gates, PRs). |
| [docs/agents/PLAN.md](docs/agents/PLAN.md) / [docs/agents/STATE.md](docs/agents/STATE.md) | Current plan and state. |
| [docs/HOME-ASSISTANT.md](docs/HOME-ASSISTANT.md) | Home Assistant voice integration. |
| [docs/AUTO-UPDATE.md](docs/AUTO-UPDATE.md) | Published-image and host updater design. |
| [docs/BUG-BASH-SANDBOX.md](docs/BUG-BASH-SANDBOX.md) | The seccomp/bwrap sandbox bug and fix. |

## License

Copyright (C) the authors. Licensed under the GNU Affero General Public License v3.0 or later
(AGPL-3.0-or-later). See [LICENSE](LICENSE). If you run a modified version as a network service, you
must offer its source code to its users.
