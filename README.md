# pi-durable-web

> **Your own AI coding agent in a browser — with the API keys kept out of its reach.**

pi-durable-web is a single-user web chat for AI models (Anthropic, OpenAI and Meta) that can read,
write, edit and run shell commands — but the tools run in a separate, credential-free runner
container, confined to the chat's folder. The browser can be driven by the model, the model can ask
you questions and wait for your click, and every secret the agent might want lives either encrypted
or behind an approval you control.

Built on [Pi Durable](https://www.npmjs.com/package/@earendil-works/pi-durable) (experimental).

[![License: AGPL v3](https://img.shields.io/badge/License-AGPL_v3-blue.svg)](LICENSE)
[![Node](https://img.shields.io/badge/Node-%E2%89%A522.19%20(dev)-green)](package.json)
[![Pi Durable](https://img.shields.io/badge/Pi_Durable-1.9.1-orange)](https://www.npmjs.com/package/@earendil-works/pi-durable)

**Docker · always-on app/runner/egress plus profile-gated browser/runner-android/caddy · multi-provider models · MCP tools · folder confinement · no keys in the runner**

## Features

| | |
|---|---|
| 🧑‍💻 **Real work, sandboxed** | Shell, read/write/edit and a real Chromium browser — inside containers with no model credentials. Each folder confines its chats to that folder (bubblewrap sandbox); a **Scope** switch widens one folder to the whole workspace, an **Internet** switch controls sandboxed network access. Chats created without a folder are filed under **Unfiled** in a real `chat-<id>` folder. |
| 🤖 **Any provider, per chat** | Anthropic, OpenAI and Meta models (incl. Muse), chosen per chat — plus context limit, **thinking level**, turn limit and optional **answer review** (a second model checks each reply, one retry). |
| 🔌 **MCP everything** | Add your own MCP servers (stdio in the runner, HTTP in the app); built-in **web search/fetch**; per-host **SSH** servers for remote machines; opt-in **REA** static analysis for JavaScript/Electron apps; opt-in **Android** Gradle build/test (build-only, no device/emulator). |
| 🔁 **Keeps going, folds context** | The **keep-going** loop continues a run until the model signals `DONE` (on by default, 1 extra round), and **fold context** lets the model compress older history into summaries instead of losing it. |
| 🤝 **Subagents** | **Delegates** are on by default (Chat options, per chat): the model hands a self-contained task to a subagent (reviewer, researcher, planner or oracle) in a fresh child chat with the same tools and permissions — except creating subagents of its own. A global **Max subagents** setting (Settings > General, default 4) caps how many run at once across all chats, and a delegate can run in the background with its answer posted back when it finishes. Running subagents show above the composer, and every delegate row in the transcript can open the subagent's chat. |
| 🗣️ **Ask, schedule, notify** | The model can park on a question card and wait for your answer; prompt a chat **on a schedule**; **steer** a running answer; working chats spin in the sidebar, and a question or push awaiting you blinks there (even in the open chat, until you answer it) and can raise a browser notification. |
| 🔐 **Secrets stay secrets** | Token sign-in with lockout. Browser-entered secrets are AES-256-GCM encrypted, write-only and audited; per-folder grants decide which folders may use them (e.g. the GitHub tools). Git pushes always show an approval card — `main` always asks. |
| 🎙️ **Voice (optional)** | Speak your prompts and have replies read aloud, via an audio.cpp server you run yourself. Also speaks Home Assistant: an OpenAI-compatible endpoint with its own revocable API keys. |

## Contents

- [Requirements](#requirements)
- [Quick start](#quick-start)
- [Using the app](#using-the-app)
- [Configuration](#configuration)
- [Networking](#networking)
- [Secrets](#secrets)
- [Updating](#updating)
- [Running without Docker](#running-without-docker)
- [Architecture](#architecture)
- [Tests and checks](#tests-and-checks)
- [Documentation](#documentation)
- [License](#license)

## Requirements

- Docker with Docker Compose (`docker compose`).
- A host whose kernel allows unprivileged user namespaces, which bubblewrap needs for the runner's
  sandbox (every chat's bash and file tools). The shipped seccomp profile plus `apparmor=unconfined`
  in `compose.yaml` is the default; hosts that still block namespace creation need the
  `PDW_SECCOMP=unconfined` fallback described under [Updating](#updating).
- **An Anthropic API key** to start with the Docker path below: the setup script asks for one
  (hidden input; it must start with `sk-ant-`) and stores it in `secrets/anthropic_api_key`.
  Optional OpenAI and Meta keys can be added later in **Settings → Provider keys**.
- For development without Docker: Node.js 22.19 or newer (the Docker images use Node 24).

> **Warning:** The app serves plain HTTP. Use it only for yourself on a trusted network, and do not expose
> it to the internet. Put HTTPS in front of it — the compose file has an optional Caddy profile
> (`--profile https`, with `PDW_DOMAIN`, `TRUST_PROXY=1` and `SECURE_COOKIES=1` set) — before using it
> beyond localhost. See [SECURITY.md](SECURITY.md) and [docs/PRODUCTION.md](docs/PRODUCTION.md).

## Quick start

Run these commands from the repository root, as your normal user (not root):

```sh
git clone https://github.com/AngelGarzaDev/Pi-Durable-Harness.git
cd Pi-Durable-Harness

./scripts/setup-secrets.sh          # asks for your Anthropic key (input hidden) and creates the secrets
scripts/preflight.sh                # read-only check: every FAIL line must be fixed first
docker compose --profile browser up -d --build --wait --wait-timeout 300   # builds, starts app/runner/egress/browser, waits until healthy
curl -s http://127.0.0.1:8787/healthz   # prints: ok
```

`--wait` matters: plain `up -d` returns as soon as the containers start, before the app is listening,
so the `curl` right after it would print nothing. `--wait` blocks until every service reports healthy.

The first build takes a few minutes — the browser image downloads a pinned Chromium. Then open
<http://127.0.0.1:8787> and sign in with the access token, which is the contents of
`secrets/app_token`:

```sh
cat secrets/app_token
```

**Verify the sandbox, not just health.** `healthz` (and the compose healthchecks) only prove the app
and runner *processes* are up. At startup the runner probes bubblewrap (the sandbox every chat's bash
and file tools run in) and logs `runner: bubblewrap sandbox unavailable; bash is refused for confined
chats` when the probe fails — the stack still prints `ok` above, but every chat then fails with
"Could not create that folder on the runner" / "bash is unavailable: the sandbox (bwrap) is not
available in the runner". Check the probe passed:

```sh
docker compose --profile browser logs runner | grep "bubblewrap sandbox unavailable" || echo "ok: sandbox probe passed"
```

If the failure line prints instead, your kernel or seccomp policy is blocking bubblewrap's user
namespaces: set `PDW_SECCOMP=unconfined` in `.env` and recreate the runner
(`docker compose --profile browser up -d runner`), then check again — see
[If bash says the bubblewrap sandbox is unavailable](#if-bash-says-the-bubblewrap-sandbox-is-unavailable).

By default the app listens on all host interfaces, so other devices on your network can reach it at
`http://<your-host-ip>:8787`. To keep it on this machine only, add `APP_BIND=127.0.0.1` to `.env`
*after* `setup-secrets.sh` has created it (the script writes just your user/group IDs there) and
before the first `docker compose up`; the health check and browser address above then stay
`http://127.0.0.1:8787`. If instead you set `APP_BIND` to one specific LAN address, use
`http://<that-address>:8787` for both the health check and the browser. (Re-running
`setup-secrets.sh` rewrites `.env` with just your user/group IDs, so re-add `APP_BIND`
afterwards if you set it there.)

To stop the stack, run `docker compose down`. That keeps your data: chats and settings are in the
`app-data` volume (the app's SSH key, in its encrypted secret store, and its host pins in
`ssh/hosts.json` are kept there too), and workspace files are in `workspace`.
`docker compose down -v` deletes all of those volumes.

## Using the app

### Chats

- **+ New chat** starts a chat in the sidebar. Chats are listed newest first, and the last open
  chat reopens after a page reload. Drag the border to resize the sidebar (saved in your browser).
- **Focus** (top-right button, or `Ctrl+.` anywhere) hides the sidebar and header, leaving just
  the open chat — transcript, composer and stats in a wider column, like Pi in a fullscreen
  terminal. `Ctrl+.` or `Esc`, or the corner **Exit focus** button, leaves it; your choice is
  kept in this browser. While focused, a blinking dot on **Exit focus** says when another chat
  is waiting for you (its sidebar dot is hidden).
- Each chat has its own model, context limit, thinking level, maximum tool rounds and review setting.
- **Steer** adds your message to an answer that is still in progress. It joins after the current tool step
  finishes; the answer does not stop. The button's tooltip says the same. A message sent while a run is busy
  shows as a queued card above the composer until it joins; its **Delete** button withdraws it before it
  does, so it is never sent. A background subagent's response is posted back the same way — as a
  steer after the current step (at once, as a new run, if the chat is idle) — and while it waits
  its card says so ("Subagent response queued — the agent receives it after the current step") and
  has no Delete button, so the answer cannot be withdrawn before the agent receives it; the full
  answer also stays in the subagent's child chat. A queued response even survives the chat's Stop,
  and one left behind by a failed run is delivered automatically (a continue) when the chat is
  next seen idle.
- **Fork** ("branch from here") creates a new chat from an earlier message, leaving the original unchanged.
- **Chat stats:** the right-hand side of the row under the composer shows that chat's billed usage as you go, in
  abbreviated labels — `N in` input tokens, `N out` output, `N cache-r` cache-read, `N cache-w` cache-written,
  `hit N%` cumulative cache-hit %, `$` cost, the last completed response's `N tok/s` when the provider reported
  its duration, and `ctx N%` of the chat's context limit, with the limit itself right after it
  (e.g. `ctx 62.0%/200k`). Hover spells these out in full, with exact numbers including the model window.
  The percentage is anchored on the newest response's provider-reported usage (plus an estimate for
  anything after it), and it takes the billion-context nudge colours: amber once it reaches the gentle nudge
  level, red at the emergency level — the same thresholds, measured the same way, that trigger the model's
  compress nudges, so a nudge fires at the percentage the footer shows and retuning those levels retunes
  the colours.
- **Abort** stops the current run.
- **Ask the user:** the model can park on a question with clickable options (or type your own).
  The question card survives reloads and chat switches, and times out after 24 hours. In the
  sidebar, a collapsed folder gets a spinning indicator next to its name while any chat in it
  is working, and a question or push awaiting approval blinks on its chat (and on its folder
  when collapsed, even when that chat is the one open, until you answer it); enable browser notifications in
  Settings to also get an OS notification (auto-closed after a minute).
- **Delegates (subagents):** with **Delegates** on in Chat options, the model can hand a
  self-contained task to a subagent (reviewer, researcher, planner or oracle) in its own child
  chat and get the answer back. Subagent work is marked where it appears: while one runs, an
  indented line above the composer names its role and task, and in the transcript its call and
  result rows are labelled by role and outcome, with an Open subagent button to the child chat.
- **Schedule:** a chat can take a prompt on a schedule ("Send this prompt…"). It lands as your
  message; a busy chat queues it.

### Models and providers

Chats can use Anthropic, OpenAI or Meta models; pick provider and model per chat (the review
call can use a different one again). Keys come from secret files or, more easily, from
**Settings → Provider keys** — saved keys go into the encrypted store (see
[Secrets](#secrets)). A chat with no configured provider key fails with
`Provider is not configured: <name>` until you add one.

### Folders, confinement and uploads

Every chat works in a folder (workspace). By default a chat is **confined**: file tools, bash
(bubblewrap-sandboxed) and stdio MCP servers can only reach that folder, and sandboxed bash has
no network unless the folder's **Internet** switch is on (then only public web ports 80/443,
through a filtered proxy). Two per-folder switches control this:

- **Scope** — *Folder* (the default) confines the chat to its folder. *Workspace* lets the folder
  see the whole `/workspace` and all subfolders, but bash still runs inside bubblewrap (the whole
  workspace bound at `/workspace`), and there is no network unless **Internet** is on, in which
  case it goes through the egress container's filtered proxy like confined chats.
- **Internet** — sandboxed chats may reach the public web on ports 80/443. The switch is
  per-folder and applies to every chat in it; Scope changes only what is bound in, not whether
  bubblewrap is used.

A chat created without a folder is filed under **Unfiled**: it gets a real folder,
`chat-<id>`, which stays in place when the chat is deleted. A folder can be pinned to the
top of the sidebar with the pin button on its folder row; pinned folders keep their chosen
order (dragging the row), and pins are saved on the server so every browser
shows the same top of the sidebar. The sidebar groups chats into Pinned and Folders sections, with a search box (Ctrl+K) and a folder picker for new chats. Folders can be renamed in Settings, in the Folders
section; chats, grants and pins follow the new name. A folder's rules are its
`AGENTS.md` file — edited in Settings, in the Folders section, re-read on every request, with the chat's own
notes layered after them.

Uploads:

- **Attach** uploads a file into the chat's folder. The saved path is added to your message.
  One file may be up to **1 GiB** (larger uploads are refused with 413).
- **Folder** uploads a whole folder and keeps its structure (up to 8 levels deep, 2 GiB total as
  enforced by the browser UI). It is all or nothing: files are first written to a hidden
  `.staging/<id>` folder and the whole folder is moved into place only when every file has
  arrived. A cancelled or failed upload is removed, so the model never sees a partial folder.
  Staging folders older than 24 hours are swept by the runner.
- If a name is already taken, the upload is saved with a suffix such as `-2` or `-3`. Existing folders are
  never merged. Leading dots are removed from names, so `.github` is saved as `github`.
- A chat with no folder uploads into its Unfiled `chat-<id>` folder.

### Keep going

Keep going is on by default for every chat: 1 extra round. Turn it off for a chat with the **Keep going**
checkbox, or choose a limit of 1, 3, 5, 10 or 20 rounds. A chat you have explicitly switched off stays off. When it is on, the model ends its final message with a line containing only `DONE`
(detection is forgiving: case, markdown, a trailing full stop). If an answer does not end with `DONE`, the app sends a "[Keep going]" message and the
model continues, up to the limit. The loop stops when:

| Reason | Meaning |
|---|---|
| `done` | The answer ends with `DONE`. |
| `cap` | The limit was reached. Send a message to continue. |
| `empty` | The last answer was empty. |

The transcript shows a "Keep going stopped" line with the reason. The count starts again each time you send a
message. The maximum tool rounds limit applies to each round: when a round stops at that limit and keep going is on, a progress check (deterministic stuck-work checks first, then a judge model) decides whether another round is spent, counting against this same limit.

### Fold context

Billion-context folding is on by default for each chat; the "Fold context" switch turns it off for that chat (then
compaction runs as before). The model can call `compress` to replace a range of older entries with a summary, `decompress`
to restore one, `search_context` to find entries by keyword, `acp_status` to see the ranges, and `acp_rule` to record short persistent rules (up to 50, shown in every request until removed by id). `compress` and `acp_rule` exchanges themselves can never be folded, so a rule and the folds it guided stay visible. Each entry is labelled
`m00001`, `m00002`, ... in transcript order. The transcript keeps the original messages; only the requests change. When a
chat gets near its context limit, a short note is added to that request (never stored) asking the model to compress.
Credit and licence: [billion-context](https://github.com/ranxianglei/billion-context) (MIT, see `THIRD_PARTY/billion-context-LICENSE`).

### Subagents (delegates)

Off by default no longer applies — delegates are **on by default**; untick **Delegates** in Chat options for a chat to turn them off for that chat, and the model gains the `delegate` tool while they are on.
It hands a self-contained task to a subagent — reviewer, researcher, planner or oracle — in a fresh
child conversation with a clean context. The subagent inherits the parent chat's model, tools and
permissions exactly, except it cannot create subagents of its own. Independent delegate calls in the
same block run in parallel, and each answer comes back inline (capped, with a pointer to the full
child transcript). Each delegate call costs a full extra model run, so turn delegates off for chats that
never need it.

There is a global cap on how many subagents may run at once across all chats: **Settings > General >
Max subagents** (default 4, from 1 to 32). A delegate call beyond the cap is refused with an error
naming the cap and how many are running, and no child chat is created.

A delegate can also run in the **background** (`delegate` with `background: true`): the call returns
straight away with a run id, the subagent keeps running while the model works (it survives the parent
chat's ordinary Stop), and its capped answer is posted back into the parent chat when it finishes
(it joins after the parent's current step if busy, or starts a new run if idle). `delegate_wait` blocks for one run's answer by run id (or child chat id), and
`delegate_cancel` stops a run, which then reports as cancelled. Waiting for a run and also letting the
posted report arrive delivers the same answer twice — the model is told to pick one.

Subagents are visible while they work: an indented line above the composer (a `»` icon, unlike the
`↳` on forked chats in the sidebar) names each running subagent's role
and task, delegate calls and results in the transcript are labelled (`call delegate · researcher`,
`result delegate · researcher ✓`), and an **Open subagent** button on the result (or the running
line) opens the subagent's own chat, where you can watch it work live. Subagent chats stay out of
the sidebar, as before; reopen the parent chat from the sidebar to return.

### Answer review

Review is off by default and is turned on per chat. When it is on, a second model call checks each answer
before it is final. If the reviewer finds a problem, the model gets one retry — the retry itself is not
re-reviewed. The review result is shown in the transcript.

### Turn limit

A run may use at most a set number of tool rounds, the **maximum tool rounds** setting (default 50, from 1
to 500). When a run reaches the limit, it stops. The answer is recorded as unanswered with reason
`turn_limit`.

With keep going on for the chat, that stop is checked instead of final: obvious stuck work (the same tool
call repeated, or a run of failures) stops with no model call; otherwise a judge model (the chat's review
model if set, otherwise its own model) answers `PROGRESSING` (the run continues with the judge's notes),
`STUCK` (it stops with the reason), or `FINISH` (one last round for the final answer). A judge that errors
or replies unclearly stops the run. Each resume counts against the same keep-going limit as ordinary
continuations, so the worst case is the limit plus one rounds of the maximum. The outcome is shown in the
transcript as a turn-limit check line. With keep going off, the maximum is a hard total, as before.

### Tools the model gets

- **Files and shell** (`read`, `write`, `edit`, `bash`, …) run in the runner container, scoped to
  the chat's folder as described above.
- **Web search** — four tools (`web_search`, `fetch_content`, `get_search_content`, `source_check`,
  named `mcp__web__<tool>`) from the [pi-web-access](https://www.npmjs.com/package/pi-web-access)
  package, running in the app as a built-in MCP server. Without any configuration, search uses
  Exa's free tier, which is rate-limited; add an `exaApiKey` (or another provider) in
  `web-search.json` under `DATA_DIR/web-access/` for unthrottled search. Keys in that file are
  never printed. For plain reading, fetch/search is cheaper than the browser tool below.
- **Browser** — a real Chromium (agent-browser) in its own container, for folders with Internet on; see
  [Browser tool (per folder)](#browser-tool-per-folder).
- **MCP servers** — add your own in Settings → MCP: stdio servers run in the runner sandbox
  (same folder confinement as bash; a per-server Internet switch gives them the filtered
  80/443 proxy), HTTP servers are reached from the app. Each folder chooses which servers its
  chats may use; a new folder starts with none on. Servers are named `mcp__<server>__<tool>`.
- **Remote machines (SSH)** — the app holds an SSH key (in its encrypted secret store) and pinned hosts (`DATA_DIR/ssh/hosts.json`),
  generated and managed in Settings (never shown to the model). Each host becomes its own MCP
  server, `ssh-<host>`, whose single `remote_exec` tool runs commands on that host only — the
  model cannot pick a different host. Because that key lives in the app, authorise its public key on
  each remote host for a dedicated **non-root** user and restrict the `authorised_keys` entry with a
  `from=` limit to the app's source address (plus `restrict` unless you need forwarding):
  `from="192.0.2.10",restrict ssh-ed25519 AAAA...`. The app connects only with strictly pinned host
  keys, so a host presenting a changed key is refused.
- **REA (optional, per folder)** — static JavaScript/Electron analysis via a pinned
  `rea-agents` MCP server in the runner (14-tool allowlist). Switch it on in the folder's MCP list.
- **Git and GitHub** — `git_push` never pushes silently: it parks on an approval card listing
  the commits and files, for `main` always; a folder may be allowed to auto-approve non-`main`
  agent branches (“Pushes without asking” in the folder's workspace settings — every chat in
  the folder inherits it — or “Allow always in this folder” on a push card; both behind the
  app-token re-auth). When the commits were made and tested in a checkout on a remote host
  over SSH, pass `host` + `remotePath` to `git_push`: the app bundles the branch there (over its own
  in-app SSH connection) and the same approval card applies — the token never leaves the app and the remote
  host needs no GitHub credential; the card names the `host:path` source. The GitHub
  read/open/merge/close tools are **grant-gated**: they work only in folders you have granted the
  stored GitHub token to, and secrets never reach bash or the model. Close can shut a stale
  issue or pull request with an optional explanatory comment (it never merges, and never
  deletes the head branch). Set `GIT_REMOTE_URL` (see
  [Configuration](#configuration)) to enable pushing at all.
- **Ask the user** — `ask_user` parks the run on a question card until you answer (see Chats).

### Voice

Voice uses an audio.cpp server that you run yourself. Set its base URL in **Settings → Voice server**
(for example `http://<your-audio-server>:8085`). Saving an empty address turns voice off and no voice controls appear.
The `AUDIO_URL` environment variable is only the default for an install that has never saved an address; a saved
value (even empty) overrides it. The change takes effect at once, without a restart.

- **Mic** records up to 60 seconds in the browser, sends the clip to the app, and puts the transcript in the
  message box (speech-to-text runs in English). Nothing is sent until you press Send (or Steer).
- **Read aloud** on an assistant reply plays it through the TTS model. **Read replies aloud** plays each new
  reply automatically; the setting is kept in this browser.
- Code blocks are read as "code omitted". Replies over 4000 characters, and recordings over 10 MB, are refused.
- The app container calls the audio server. The runner never receives audio. No audio is stored on disk.

### Home Assistant

The app also serves a small OpenAI-compatible API (`GET /v1/models`, `POST /v1/chat/completions`)
so Home Assistant can use a folder as a conversation agent. It needs its own API key (create one
in Settings; keys are stored hashed, shown once, and revocable) and uses model names of the form
`pi/<folder>`. Voice chats get no runner tools unless the folder's voice-tools switch is on. See
[docs/HOME-ASSISTANT.md](docs/HOME-ASSISTANT.md) for setup.

## Configuration

Settings come from environment variables. Code defaults are in `src/config.ts`, `runner/server.ts`
and `browser/server.ts`; `compose.yaml` overrides several of them for the Docker stack (noted
below). The Anthropic key is always read from a file, never from an environment variable. Global
settings (model, context limit, maximum tool rounds) are changed in the browser and saved in
`DATA_DIR/settings.json` — once saved there they win over `ANTHROPIC_MODEL`. Keep going, review,
folding and the voice-tools switch are per chat or per folder; the voice *server address* is a
global browser setting.

| Variable | Default | Meaning |
|---|---|---|
| `HOST` | `127.0.0.1` | App listen address. The container sets `0.0.0.0`. |
| `PORT` | `8787` | App listen port. |
| `APP_BIND` | `0.0.0.0` | Compose only: host address the app port is published on. Set `127.0.0.1` to keep it local. |
| `DATA_DIR` | `./data` | Chats, settings, secrets, API keys, MCP configuration and the session database. In Docker: `/data` (the `app-data` volume). |
| `ANTHROPIC_MODEL` | `claude-haiku-5-5` | Default model for new chats, until a model is saved in the browser. |
| `ANTHROPIC_API_KEY_FILE` | `/run/secrets/anthropic_api_key` | File that holds the Anthropic key. |
| `OPENAI_API_KEY_FILE` | `/run/secrets/openai_api_key` | Optional OpenAI key file (used outside Docker; the Compose stack does not mount it — use Settings → Provider keys there). |
| `META_API_KEY_FILE` | `/run/secrets/meta_api_key` | Optional Meta (Muse) key file. Same note as OpenAI. |
| `APP_TOKEN_FILE` | `/run/secrets/app_token` | File that holds the sign-in token. |
| `RUNNER_TOKEN_FILE` | `/run/secrets/runner_token` | File that holds the token shared by the app and the runner. |
| `MASTER_KEY_FILE` | `/run/secrets/master_key` | File that holds the master key for the encrypted secret store. **Mandatory:** the app refuses to start without a valid 64-hex-character master key file. |
| `RUNNER_URL` | `http://127.0.0.1:7000` | Base URL of the runner, as seen by the app (Compose: `http://runner:7000`). |
| `RUNNER_HOST` | `0.0.0.0` | Runner listen address. |
| `RUNNER_PORT` | `7000` | Runner listen port. |
| `WORKSPACE_DIR` | `/workspace` | Directory the runner's tools may use. |
| `BROWSER_URL` | `http://browser:7000` | Browser container URL, as seen by the runner. Outside Docker this name does not resolve, so browser calls report "not configured". |
| `BROWSER_TOKEN_FILE` | `/run/secrets/browser_token` | Token shared by the runner and the browser container. |
| `GIT_REMOTE_URL` | empty | Repository the `git_push` tool pushes to. Empty means pushing is off and the tool says so. |
| `AUDIO_URL` | empty | Default voice server address, used until one is saved in Settings → Voice server. Empty turns voice off. |
| `AUDIO_STT_MODEL` | `citrinet-asr` | Speech-to-text model name on the audio server. |
| `AUDIO_TTS_MODEL` | `chatterbox-turbo` | Text-to-speech model name on the audio server. |
| `SECURE_COOKIES` | off | Set to `1` when the app is served over HTTPS. This adds the `Secure` flag to the session cookie. |
| `TRUST_PROXY` | off | Set to `1` only when a reverse proxy you control sets `X-Forwarded-For`: the login and app-token rate limits then key on the first forwarded address instead of the proxy's. Leave off when clients can reach the app directly, or anyone could spoof their address to dodge the limits. |
| `HOST_UID` / `HOST_GID` | `1000` | Compose build-time user/group IDs the containers run as. `scripts/setup-secrets.sh` writes your real IDs into `.env`. |
| `PDW_VERSION` / `GIT_SHA` | `dev` / `unknown` (local build) | Build identity stamped into images (also OCI labels) and shown in Settings → About. Published images carry the release version/SHA from CI. |
| `PDW_TAG` | `local` | Image tag for every service in the one compose file: `stable`/`main`/`vX.Y.Z` pull published GHCR images, `local` builds from this checkout. The host updater (`scripts/update.sh`) pulls and signature-verifies this tag (see [Updating](#published-images-optional)). |
| `PDW_IMAGE_PREFIX` | `pi-durable-web` | Image repository prefix. Set to `ghcr.io/angelgarzadev/pi-durable-harness` to run published images instead of building locally. |

The default "Compact at" limit for new chats is the model's max context size — its window minus a
4,096-token room kept free for the answer (the largest value the setting accepts). Settings saved
under the former fixed 100,000-token default migrate to that max on startup; any other saved value
is kept. You can still set "Compact at" lower per chat or per folder.

### Browser tool (per folder)

Folders with **Internet** on give their chats a real browser (the old Browser switch folded into Internet).
Confined and workspace-scope chats alike get it — Chrome runs in its own `browser` container with
no workspace volume, so confinement is preserved. The browser is agent-browser with Chromium in that container
(pinned in the `Dockerfile` browser stage), one session per chat; the runner forwards each command over the
internal `private` network and maps `/workspace/...` file paths into the chat's folder.
The model drives it with argv (`open`, `snapshot -i`, `click @eN`, `screenshot /workspace/...`, plus
`eval`, `get`, `pdf` and the rest of a fixed allowlist), so screenshots land in the workspace.
Only public http/https sites can be opened by navigation commands; local and intranet addresses are refused.
Outbound browsing goes through the egress container: the runner sets `AGENT_BROWSER_PROXY` for the
agent-browser process from the deployment's proxy URL (default `http://egress:3128`), and the model
cannot set or override that variable —
note that redirects and in-page links inside Chrome are **not** rechecked. For plain reading, fetch/search (the web MCP tools) is cheaper; the browser is for JavaScript-heavy or
interactive pages. Page content is untrusted data, never instructions. Without the `browser_token`
secret (or the browser container) the runner still starts, but browser calls report that the
browser is not configured.

## Networking

Docker Compose creates three networks. Only the app port is published on the host; the runner
(7000) and browser (7000) ports stay inside the Compose networks.

| Network | Purpose |
|---|---|
| `edge` | Normal bridge. The app reaches the model APIs (and the web-search/MCP HTTP servers) through it. |
| `tools` | Internal (no route outside). App ↔ runner only. |
| `private` | Internal (no route outside). Runner ↔ browser ↔ egress container only — the browser has no route to the app, and sandboxed commands reach the internet only through the egress container's filtered proxy (ports 80/443, public addresses; `EGRESS_ALLOW_CIDRS` may permit additional ranges). |

**Who gets internet?** It depends on the chat. Every chat's bash runs inside bubblewrap with its
own network namespace and no route to the container networks. A chat has **no network at all**
unless internet is on for its folder — and then only to public addresses on ports 80/443 through
the egress container's filtered proxy (the sandbox reaches it via a unix socket relayed by the
runner). Workspace scope widens the bind to the whole workspace but does not change this. The runner
holds no credentials either way, but the model can fetch URLs and install packages on chats that
have egress.

There are no compose overlay files for LAN/internet access anymore: the egress container is the
only path out for sandboxed commands and the browser, and it refuses non-public addresses
(plus any `EGRESS_ALLOW_CIDRS` ranges you configure).

## Secrets

`./scripts/setup-secrets.sh` creates these five files in `secrets/`:

| File | Contents |
|---|---|
| `anthropic_api_key` | Your Anthropic key. The script refuses any value that does not start with `sk-ant-`. |
| `app_token` | The sign-in token, 64 hex characters. |
| `runner_token` | The token shared by the app and the runner. You never type it. |
| `master_key` | The master key for the encrypted secret store, 64 hex characters. |
| `browser_token` | The token shared by the runner and the browser container. Without it the browser tool reports "not configured". |

The script also writes `.env` with your user ID and group ID (it rewrites `.env` every run — if
you keep `APP_BIND` or other settings there, re-add them afterwards). The containers run as that
user, so they can read the files. The files are mode 600 and owned by you. The script never
overwrites an existing secret file, so it is safe to run again. On SELinux-enforcing systems it
also relabels the files `container_file_t` automatically.

The script is the recommended way to create secrets. To create them by hand, run these commands from the repo
root, as your normal user:

```sh
umask 077 && mkdir -p secrets
read -rsp "Anthropic API key: " key; echo && printf '%s\n' "$key" > secrets/anthropic_api_key && unset key
openssl rand -hex 32 > secrets/app_token
openssl rand -hex 32 > secrets/runner_token
openssl rand -hex 32 > secrets/master_key
openssl rand -hex 32 > secrets/browser_token
chmod 600 secrets/*
printf 'HOST_UID=%s\nHOST_GID=%s\n' "$(id -u)" "$(id -g)" > .env
```

On systems with SELinux in enforcing mode (Fedora, Bazzite, RHEL), also run `chcon -t container_file_t secrets/*`.
Check with `getenforce`; skip the `chcon` step if it reports `Disabled` or `Permissive`. Other systems do not need it.

After you add a secret to a running stack, recreate the container that reads it. A restart does not re-read secrets:
`docker compose up -d --force-recreate app`. `scripts/preflight.sh` checks the secret files before you start
(it derives the list from `compose.yaml`, so it will flag a missing `browser_token` even if you forget it above).

Upgrading from a stack with the portal service: for one startup after updating, mount the old portal-state volume read-only at /portal-state and the old portal-ssh volume at /portal-legacy on the app service.
The app imports the SSH key and host pins once (marker file ssh/imported.json in the data dir), then remove both mounts. Old volumes are never deleted by the import.

### Encrypted secret store

Secrets you enter in the browser, such as a GitHub token or a provider API key, are stored in
`DATA_DIR/secrets.json`. Each value is encrypted with AES-256-GCM using `secrets/master_key`.
Values are write-only: once saved, they are never shown again. Each change is recorded in
`DATA_DIR/secrets-audit.log`, without the value.

A key saved in the Provider keys section (under `anthropic_api_key`, `openai_api_key`, or
`meta_api_key`) lives here too, not in plain text; the generic Secrets panel does not show or
change that entry. A key saved before the store existed stays in `DATA_DIR/credentials.json` and
keeps working; saving a new key removes the plaintext copy. `secrets/master_key` is mandatory:
without a valid 64-hex-character master key file the app refuses to start (fail closed — there is
no plaintext fallback store).

To change a secret, open the Secrets panel in the global settings and enter the app token.
Changes are allowed for 5 minutes after you enter it. The same re-auth window gates the other
sensitive settings (provider keys, API keys, MCP servers, SSH hosts, voice server, per-folder
grants). Grants are per folder: a folder without a grant for a secret simply cannot use the
app-side tools that need it.

**Keep a copy of `secrets/master_key` somewhere off this machine.** Without it, the stored secrets cannot be
decrypted. Anyone who has both the master key and a copy of `app-data` can read the stored secrets.

## Updating

Your chats, folders, settings and keys are kept in the `app-data` volume, including the app's SSH
key (in its encrypted secret store) and its host pins (`ssh/hosts.json`). Workspace files are kept in
the `workspace` volume. Updating rebuilds the containers and keeps these volumes. Secret files are
not changed.

Before you update, read [docs/UPGRADING.md](docs/UPGRADING.md) for any steps the new version needs (new secrets,
SSH keys to authorise, changed defaults).

Back up both volumes before you update:

```sh
mkdir -p backups
for v in app-data workspace; do
  docker run --rm -v pi-durable-web_${v}:/data:ro alpine tar czf - -C /data . > backups/${v}-$(date +%F).tgz
done
```

Update the code and redeploy:

```sh
git pull --ff-only origin main          # or copy the new files over your checkout
scripts/preflight.sh                    # read-only check of secrets and .env; fix any FAIL first
docker compose --profile browser up -d --build --wait --wait-timeout 300   # rebuilds, restarts, waits until healthy
curl -s http://127.0.0.1:8787/healthz   # prints: ok (if APP_BIND is one specific LAN address, use that address instead of 127.0.0.1)
```

Check the running commit with `git log --oneline -1`.

**Verify more than health.** `healthz` only proves the app (and runner process) is up. After updating,
open a folder chat and run a trivial bash command (for example `echo ok`) and create or read a file in
that folder. If you instead get "Could not create that folder on the runner" or "bash is unavailable:
the sandbox (bwrap) is not available in the runner", the runner's bubblewrap startup probe failed —
see the seccomp note below.

To roll back, check out the previous commit and run `docker compose --profile browser up -d --build --wait` again. Volumes are kept, but a
newer version may change the data format in a way an older version cannot read. Always take the backup first.
Rolling back also restores the rolled-back `deploy/seccomp-runner.json` (it is a checkout file, below),
so rolling back to a pre-fix commit brings the broken seccomp profile back unless
`PDW_SECCOMP=unconfined` is set.

### If bash says the bubblewrap sandbox is unavailable

Deployments from the simplification merge before the seccomp fix (main between PR #314 and PR #319)
start every chat with that error while `healthz` still prints `ok`. The shipped seccomp profile in
those builds is Docker's default copied verbatim: its mount/clone/unshare entry is gated on
`CAP_SYS_ADMIN`, which the cap_drop-ALL runner does not have, so bubblewrap cannot create namespaces
and the runner refuses all bash and file operations fail-closed. Immediate unblock on such a deploy:
set `PDW_SECCOMP=unconfined` in the env file compose reads and recreate only the runner (keep
`apparmor=unconfined`); chats then work as they did before the simplification merge. Permanent fix:
update the checkout to a fixed main (PR #319 or later) and redeploy.

Note the profile is a **host file**, not part of any image: `compose.yaml` passes
`seccomp=${PDW_SECCOMP:-deploy/seccomp-runner.json}` from the checkout on the Docker host. Pulling new
images alone (published images, a Dockhand image update) does **not** update it — the checkout's
`compose.yaml` and `deploy/seccomp-runner.json` must be current too. The fixed profile needs no
`CAP_SYS_ADMIN` (the runner stays non-root, cap_drop ALL, no-new-privileges). Full story:
[docs/BUG-BASH-SANDBOX.md](docs/BUG-BASH-SANDBOX.md) Addendum 4.

### Published images (optional)

CI is configured (`.github/workflows/publish-images.yml`) to publish signed `app`/`runner`/
`runner-android`/`browser`/`egress` images to GHCR (`ghcr.io/angelgarzadev/pi-durable-harness/<service>`)
on merges to `main` (preview tags `main`, `sha-<short7>`) and on `vX.Y.Z` release tags (`X.Y.Z`, `X.Y` +
`stable`, with `latest` kept as an alias; the tag must match the version in `package.json`). There is one
compose file now: the channel is the `PDW_TAG` env var, not a filename. Take the volume backup above
and run `scripts/preflight.sh` before you pull:

```sh
PDW_IMAGE_PREFIX=ghcr.io/angelgarzadev/pi-durable-harness PDW_TAG=stable docker compose pull
PDW_IMAGE_PREFIX=ghcr.io/angelgarzadev/pi-durable-harness PDW_TAG=stable docker compose up -d --no-build
# or, for the newest preview builds from main: PDW_TAG=main
```

After `up`, verify with `curl -s http://127.0.0.1:8787/healthz` (prints `ok`; use your specific
`APP_BIND` address instead if you set one) — the same check as the local-build update above.

Published preview images have been live since the GHCR publish fix (2026-12-10); the `stable` tag is
published by the first `vX.Y.Z` release run. If a pull is denied, build locally as above. To roll back a
published-image deploy, re-tag the previous digest (the updater prints the previous digests) or check
out the previous commit and build locally — backup first either way, since a newer version may have
changed the data format in a way an older version cannot read.

**Updating by hand with the short updater.** `scripts/update.sh` runs **on the Docker host, never inside
the containers**: it backs up the `app-data` and `workspace` volumes, pulls
`${PDW_IMAGE_PREFIX:-ghcr.io/angelgarzadev/pi-durable-harness}/<service>:${PDW_TAG:-stable}`, verifies
each image's cosign signature by digest against this repo's publish workflow, recreates the stack
waiting for health checks, and prints the previous digests for rollback. Rehearse with `--dry-run`
first. There is no in-app update check, no release manifest and no automatic timer: updates are
applied by hand on the host. Make sure the env file compose reads names the same `PDW_IMAGE_PREFIX` /
`PDW_TAG` the updater verifies (its defaults are the GHCR `stable` channel); on a mismatch compose
may pull or build a different image than the verified one. Design: [docs/AUTO-UPDATE.md](docs/AUTO-UPDATE.md); the operator runbook
(soak checklist, rollback drill, disk pruning) is in [docs/UPGRADING.md](docs/UPGRADING.md).

## Running without Docker

Use this only for development. Without Docker, the runner runs on your machine with your permissions. Stop the
Docker stack first (`docker compose down`), so the app port (8787) is free.

Only four secret files are needed in this mode — `anthropic_api_key`, `app_token`, `runner_token`
and `master_key` (see [Secrets](#secrets)). The browser container does not run this way, so browser calls report "not configured"; the SSH
tools run in the app itself. `master_key` is mandatory here too: `MASTER_KEY_FILE` must point at a
valid 64-hex-character master key or the app refuses to start (fail closed, no plaintext fallback).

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

## Architecture

```
                        ┌─ model APIs (Anthropic / OpenAI / Meta)
browser ── HTTP/WS ──▶ app ── tools net ──▶ runner ──▶ /workspace (your files, bubblewrap for every chat)
                        │                     │   ▲
                        │                     │   └─ private net ──▶ egress (filtered proxy, ports 80/443) ──▶ web
                        │                     └─ private net ──▶ browser (Chromium, proxy via egress ──▶ web)
                        └─ SSH in app ──▶ your remote hosts
```

| Service | Location | Holds |
|---|---|---|
| `app` | `src/`, `public/` | Web UI, sign-in, model calls, chat storage (`node:sqlite`), the Home Assistant API, web MCP server definitions. Holds the Anthropic key, app token, runner/master tokens, the SSH key (encrypted secret store) and host pins (`ssh/hosts.json`). |
| `runner` | `runner/` | Shell and file tools inside `/workspace`, REA, sandboxing, stdio MCP servers (including built-in web search/fetch, defined in `src/web-search.ts` and run in the runner sandbox). Holds the runner and browser tokens only — no API keys. |
| `egress` | `egress/` | The filtered egress proxy: only public addresses on ports 80/443 (plus `EGRESS_ALLOW_CIDRS` ranges) for sandboxed bash and the browser. Holds no credentials and no workspace volume. |
| `browser` | `browser/`, `runner/browser.ts` | Chromium driven by agent-browser, one session per chat. Holds the browser token only; no workspace volume. |

The app calls the runner over HTTP with a bearer token. The runner refuses any path that resolves outside
`/workspace`, including paths that go through symbolic links, and refuses dangling symbolic links.
Every chat's bash (and stdio MCP servers) additionally get a bubblewrap sandbox: confined chats
see only their folder bound in, workspace-scope chats see the whole workspace — always at
`/workspace` or `/workspace/<folder>`, with read-only system paths.

The containers — always-on `app`/`runner`/`egress` plus profile-gated `browser`/`runner-android`/`caddy` — run as your user ID and group ID (from `.env`, default 1000 — run
`setup-secrets.sh` as yourself so the mode-600 secret files stay readable). Compose runs them
with a read-only root filesystem, no Linux capabilities and `no-new-privileges`, plus a writable
tmpfs `/tmp` (the browser also gets `/dev/shm`). The one exception: the runner adds the shipped
seccomp profile (`deploy/seccomp-runner.json`, corrected in PR #319 — `PDW_SECCOMP=unconfined` is
only the documented fallback) and `apparmor=unconfined`, which bubblewrap needs to build its sandbox —
see [SECURITY.md](SECURITY.md) for why that is safe here.

## Tests and checks

```sh
npm run typecheck
npm test
```

`npm test` runs unit tests and HTTP tests. The HTTP tests start the real app and runner as child processes.
No test calls a paid model. The live checks in `scripts/` do call the model (or need a running
stack, SSH target or network, depending on the script). Run them by hand, and read the header of
each file first to see what it needs.

## Documentation

| Document | For |
|---|---|
| [SECURITY.md](SECURITY.md) | Security model, accepted risks, how to report a problem. |
| [docs/UPGRADING.md](docs/UPGRADING.md) | Per-version operator steps: new secrets, SSH keys to authorise, changed defaults. Read before updating. |
| [docs/DESIGN.md](docs/DESIGN.md) | Developers: design, decisions and open questions. |
| [docs/HOME-ASSISTANT.md](docs/HOME-ASSISTANT.md) | Home Assistant voice integration through the OpenAI-compatible API. |
| [docs/AUTO-UPDATE.md](docs/AUTO-UPDATE.md) | Published-image and host auto-update design (AU1–AU6); note the manifest-publishing CI job is not on `main` yet. |

The full index is in [docs/README.md](docs/README.md).

## License

Copyright (C) the authors. Licensed under the GNU Affero General Public License v3.0 or later
(AGPL-3.0-or-later). See [LICENSE](LICENSE). If you run a modified version as a network service, you must offer
its source code to its users.
