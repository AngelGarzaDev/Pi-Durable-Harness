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
[![Pi Durable](https://img.shields.io/badge/Pi_Durable-1.9.0-orange)](https://www.npmjs.com/package/@earendil-works/pi-durable)

**Docker · five containers · multi-provider models · MCP tools · folder confinement · no keys in the runner**

## Features

| | |
|---|---|
| 🧑‍💻 **Real work, sandboxed** | Shell, read/write/edit and a real Chromium browser — inside containers with no model credentials. Each folder confines its chats to that folder (bubblewrap sandbox); an **Orchestrator** switch widens one folder to the whole workspace, an **Internet** switch controls sandboxed network access. Folderless chats get a private folder that lives and dies with the chat. |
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
- **An Anthropic API key** to start with the Docker path below: the setup script asks for one
  (hidden input; it must start with `sk-ant-`) and stores it in `secrets/anthropic_api_key`.
  Optional OpenAI and Meta keys can be added later in **Settings → Provider keys**.
- For development without Docker: Node.js 22.19 or newer (the Docker images use Node 24).

> **Warning:** The app serves plain HTTP. Use it only for yourself on a trusted network, and do not expose
> it to the internet. Put HTTPS in front of it, and set `SECURE_COOKIES=1`, before using it beyond localhost.
> See [SECURITY.md](SECURITY.md).

## Quick start

Run these commands from the repository root, as your normal user (not root):

```sh
git clone https://github.com/AngelGarzaDev/Pi-Durable-Harness.git
cd Pi-Durable-Harness

./scripts/setup-secrets.sh          # asks for your Anthropic key (input hidden) and creates the secrets
scripts/preflight.sh                # read-only check: every FAIL line must be fixed first
docker compose up -d --build        # builds the images and starts all five containers
curl -s http://127.0.0.1:8787/healthz   # prints: ok
```

The first build takes a few minutes — the browser image downloads a pinned Chromium. Then open
<http://127.0.0.1:8787> and sign in with the access token, which is the contents of
`secrets/app_token`:

```sh
cat secrets/app_token
```

By default the app listens on all host interfaces, so other devices on your network can reach it at
`http://<your-host-ip>:8787`. To keep it on this machine only, add `APP_BIND=127.0.0.1` to `.env`
*after* `setup-secrets.sh` has created it (the script writes just your user/group IDs there) and
before the first `docker compose up`; the health check and browser address above then stay
`http://127.0.0.1:8787`. If instead you set `APP_BIND` to one specific LAN address, use
`http://<that-address>:8787` for both the health check and the browser. (Re-running
`setup-secrets.sh` rewrites `.env` with just your user/group IDs, so re-add `APP_BIND`
afterwards if you set it there.)

To stop the stack, run `docker compose down`. That keeps your data: chats and settings are in the
`app-data` volume, workspace files in `workspace`, and the portal's SSH key and host list in
`portal-state`. `docker compose down -v` deletes all of those volumes.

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
  follow-up after the current answer (at once, as a new run, if the chat is idle) — and while it waits
  its card says so ("Subagent response queued — the agent receives it after the current answer") and
  has no Delete button, so the answer cannot be withdrawn before the agent receives it; the full
  answer also stays in the subagent's child chat.
- **Fork** ("branch from here") creates a new chat from an earlier message, leaving the original unchanged.
- **Chat stats:** the right-hand side of the row under the composer shows that chat's billed usage as you go — ↑ input
  tokens, ↓ output, R cache-read, W cache-written, CH cumulative cache-hit %, $ cost, the last
  completed response's tok/s when the provider reported its duration, and ctx %
  of the chat's context limit, with the limit itself right after it (e.g. `ctx 62.0% of 200k`).
  The percentage is anchored on the newest response's provider-reported usage (plus an estimate for
  anything after it), and it takes the billion-context nudge colours: amber once it reaches the gentle nudge
  level, red at the emergency level — the same thresholds, measured the same way, that trigger the model's
  compress nudges, so a nudge fires at the percentage the footer shows and retuning those levels retunes
  the colours. Hover for exact numbers, including the model window.
- **Abort** stops the current run.
- **Ask the user:** the model can park on a question with clickable options (or type your own).
  The question card survives reloads and chat switches, and times out after 24 hours. In the
  sidebar, a collapsed folder gets a spinning indicator next to its name while any chat in it
  is working, and a question or push awaiting approval blinks on its chat (and on its folder
  when collapsed, even when that chat is the one open, until you answer it); enable browser notifications in
  Settings to also get an OS notification (auto-closed after a minute).
- **Delegates (subagents):** with **Delegates** on in Chat options, the model can hand a
  self-contained task to a subagent (reviewer, researcher, planner or oracle) in its own child
  chat and get the answer back. Subagent work is marked everywhere it appears: while one runs, a
  "SUBAGENT RUNNING" card above the composer names its role and task (and the working line turns
  accent-coloured); in the transcript its call and result rows carry a SUBAGENT badge (role,
  status, child chat) instead of looking like ordinary tool steps; and opening the child chat
  shows a banner saying these are the subagent's turns, with a way back to the parent chat.
- **Schedule:** a chat can take a prompt on a schedule ("Send this prompt…"). It lands as your
  message; a busy chat queues it.

### Models and providers

Chats can use Anthropic, OpenAI or Meta models; pick provider and model per chat (the review
call can use a different one again). Keys come from secret files or, more easily, from
**Settings → Provider keys** — saved keys go into the encrypted store (see
[Secrets](#secrets)). A chat with no configured provider key fails with
`Provider is not configured: <name>` until you add one.

### Folders, confinement and uploads

Each chat works in a folder (workspace). By default a chat is **confined**: file tools, bash
(bubblewrap-sandboxed) and stdio MCP servers can only reach that folder, and sandboxed bash has
no network unless the folder's **Internet** switch is on (then only public web ports 80/443,
through a filtered proxy). Two per-folder switches change this:

- **Orchestrator** — the folder sees the whole `/workspace` and all subfolders, but bash still
  runs inside bubblewrap (the whole workspace bound at `/workspace`), and there is no network
  unless **Internet** is on, in which case it goes through the egress container's filtered
  proxy like confined chats.
- **Internet** — sandboxed chats may reach the public web on ports 80/443. Each chat inherits
  its folder's switch; the globe button in the chat box (next to attach and the mic) toggles an
  explicit per-chat override that wins over the folder until toggled again. Orchestrator
  changes only what is bound in, not whether bubblewrap is used.

A chat with no folder is confined to a private folder, `pdw-chat-<id>`, created for it and
deleted when the chat is deleted (the sidebar's main chat included). A folder can be pinned to
the top of the sidebar with the pin button on its folder row; pinned folders keep their chosen
order (up/down arrows, or dragging the row), and pins are saved on the server so every browser
shows the same top of the sidebar. Folders can be renamed from
the workspace dialog; chats, grants and pins follow the new name. A folder's rules are its
`AGENTS.md` file — edited in the workspace dialog, re-read on every request, with the chat's own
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
- A chat with no folder uploads into its private `pdw-chat-<id>` folder.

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
to restore one, `search_context` to find entries by keyword, and `acp_status` to see the ranges. Each entry is labelled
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
chat's ordinary Stop), and its capped answer is posted back into the parent chat as a follow-up when
it finishes. `delegate_wait` blocks for one run's answer by run id (or child chat id), and
`delegate_cancel` stops a run, which then reports as cancelled. Waiting for a run and also letting the
posted follow-up arrive delivers the same answer twice — the model is told to pick one.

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
- **Browser** — a real Chromium (agent-browser) in its own container, per folder switch; see
  [Browser tool (per folder)](#browser-tool-per-folder).
- **MCP servers** — add your own in Settings → MCP: stdio servers run in the runner sandbox
  (same folder confinement as bash; a per-server Internet switch gives them the filtered
  80/443 proxy), HTTP servers are reached from the app. Each folder chooses which servers its
  chats may use; a new folder starts with none on. Servers are named `mcp__<server>__<tool>`.
- **Remote machines (portal)** — the `portal` container holds an SSH key and pinned hosts,
  generated and managed in Settings (never shown to the model). Each host becomes its own MCP
  server, `ssh-<host>`, whose single `remote_exec` tool runs commands on that host only — the
  model cannot pick a different host.
- **REA (optional, per folder)** — static JavaScript/Electron analysis via a pinned
  `rea-agents` MCP server in the runner (14-tool allowlist). Switch it on in the folder's MCP list.
- **Git and GitHub** — `git_push` never pushes silently: it parks on an approval card listing
  the commits and files, for `main` always; a folder may be allowed to auto-approve non-`main`
  agent branches (“Pushes without asking” in the folder's workspace settings — every chat in
  the folder inherits it — or “Allow always in this folder” on a push card; both behind the
  app-token re-auth). When the commits were made and tested in a checkout on a remote host
  over SSH, pass `host` + `remotePath` to `git_push`: the app bundles the branch there (via the
  portal) and the same approval card applies — the token never leaves the app and the remote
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
| `MASTER_KEY_FILE` | `/run/secrets/master_key` | File that holds the master key for the encrypted secret store. Without it the store is off. |
| `RUNNER_URL` | `http://127.0.0.1:7000` | Base URL of the runner, as seen by the app (Compose: `http://runner:7000`). |
| `RUNNER_HOST` | `0.0.0.0` | Runner listen address. |
| `RUNNER_PORT` | `7000` | Runner listen port. |
| `WORKSPACE_DIR` | `/workspace` | Directory the runner's tools may use. |
| `PORTAL_URL` | empty | Portal MCP endpoint. Compose sets `http://portal:8000/mcp`; empty turns the portal tools off. |
| `PORTAL_TOKEN_FILE` | `/run/secrets/portal_token` | Token the app uses to reach the portal MCP endpoint. |
| `PORTAL_ADMIN_URL` | empty | Portal admin API (SSH key, host list). Compose sets `http://portal:8001`. |
| `PORTAL_ADMIN_TOKEN_FILE` | `/run/secrets/portal_admin_token` | Token for the portal admin API. The portal container refuses to start without this secret. |
| `BROWSER_URL` | `http://browser:7000` | Browser container URL, as seen by the runner. Outside Docker this name does not resolve, so browser calls report "not configured". |
| `BROWSER_TOKEN_FILE` | `/run/secrets/browser_token` | Token shared by the runner and the browser container. |
| `GIT_REMOTE_URL` | empty | Repository the `git_push` tool pushes to. Empty means pushing is off and the tool says so. |
| `AUDIO_URL` | empty | Default voice server address, used until one is saved in Settings → Voice server. Empty turns voice off. |
| `AUDIO_STT_MODEL` | `citrinet-asr` | Speech-to-text model name on the audio server. |
| `AUDIO_TTS_MODEL` | `chatterbox-turbo` | Text-to-speech model name on the audio server. |
| `SECURE_COOKIES` | off | Set to `1` when the app is served over HTTPS. This adds the `Secure` flag to the session cookie. |
| `TRUST_PROXY` | off | Set to `1` only when a reverse proxy you control sets `X-Forwarded-For`: the login and app-token rate limits then key on the first forwarded address instead of the proxy's. Leave off when clients can reach the app directly, or anyone could spoof their address to dodge the limits. |
| `HOST_UID` / `HOST_GID` | `1000` | Compose build-time user/group IDs the containers run as. `scripts/setup-secrets.sh` writes your real IDs into `.env`. |
| `PDW_VERSION` | `latest` (registry) / `dev` (local build) | Legacy for manual deploys: tag used by `compose.registry.yaml` (the host updater's digest-pin template). Manual deploys pick the channel by compose filename instead — `compose.stable.yaml` or `compose.main.yaml` — with no env setting. Also stamped into built images as the version shown in Settings → About (see [Updating](#published-images-optional)). |
| `GIT_SHA` | `unknown` | Git commit stamped into built/published images alongside `PDW_VERSION`; the `main`-channel update check compares builds by it. |
| `UPDATE_MODE` | `off` | App update-check mode: `off` never polls, `notify`/`auto` poll the release manifest and report in **Settings → About**. The app never applies an update itself — applying is the host updater's job (see [Updating](#published-images-optional)). |
| `UPDATE_CHANNEL` | `stable` | Update channel, `stable` or `main`; selects the default manifest URL when `UPDATE_MANIFEST_URL` is empty. |
| `UPDATE_MANIFEST_URL` | empty (= channel default) | Release manifest to poll. Defaults: the GitHub Release asset on `stable`, `update-manifest.json` on `main` — neither is published yet, so the defaults currently 404 (see [Updating](#published-images-optional)). |
| `UPDATE_POLL_MS` | `86400000` | How often the app re-polls the manifest in `notify`/`auto` mode (24 h). |

The default "Compact at" limit for new chats is the model's max context size — its window minus a
4,096-token room kept free for the answer (the largest value the setting accepts). Settings saved
under the former fixed 100,000-token default migrate to that max on startup; any other saved value
is kept. You can still set "Compact at" lower per chat or per folder.

### Browser tool (per folder)

A folder can give its chats a real browser: in the folder's workspace dialog, switch on **Browser** (off by
default). Confined chats (Orchestrator off) get it too — Chrome runs in its own `browser` container with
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
(7000), browser (7000) and portal (8000/8001) ports stay inside the Compose networks.

| Network | Purpose |
|---|---|
| `edge` | Normal bridge. The app reaches the model APIs (and the web-search/MCP HTTP servers) through it. |
| `tools` | Internal (no route outside). App ↔ runner, and app ↔ portal. |
| `private` | Internal (no route outside). Runner ↔ browser ↔ egress container only — the browser has no route to the app, and sandboxed commands reach the internet only through the egress container's filtered proxy (ports 80/443, public addresses; `EGRESS_ALLOW_CIDRS` may permit additional ranges). |

**Who gets internet?** It depends on the chat. Every chat's bash runs inside bubblewrap with its
own network namespace and no route to the container networks. A chat has **no network at all**
unless internet is on for that chat — by its folder's Internet switch, or by the per-chat globe
toggle in the chat box overriding it — and then only to public addresses on ports 80/443 through
the egress container's filtered proxy (the sandbox reaches it via a unix socket relayed by the
runner). Orchestrator widens the bind to the whole workspace but does not change this. The runner
holds no credentials either way, but the model can fetch URLs and install packages on chats that
have egress.

There are no compose overlay files for LAN/internet access anymore: the egress container is the
only path out for sandboxed commands and the browser, and it refuses non-public addresses
(plus any `EGRESS_ALLOW_CIDRS` ranges you configure).

## Secrets

`./scripts/setup-secrets.sh` creates these seven files in `secrets/`:

| File | Contents |
|---|---|
| `anthropic_api_key` | Your Anthropic key. The script refuses any value that does not start with `sk-ant-`. |
| `app_token` | The sign-in token, 64 hex characters. |
| `runner_token` | The token shared by the app and the runner. You never type it. |
| `master_key` | The master key for the encrypted secret store, 64 hex characters. |
| `portal_token` | The token the app uses to reach the portal's MCP endpoint. |
| `portal_admin_token` | The token the app uses for the portal admin API (hosts, SSH keys). Required; the portal does not start without it. |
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
openssl rand -hex 32 > secrets/portal_token
openssl rand -hex 32 > secrets/portal_admin_token
openssl rand -hex 32 > secrets/browser_token
chmod 600 secrets/*
printf 'HOST_UID=%s\nHOST_GID=%s\n' "$(id -u)" "$(id -g)" > .env
```

On systems with SELinux in enforcing mode (Fedora, Bazzite, RHEL), also run `chcon -t container_file_t secrets/*`.
Check with `getenforce`; skip the `chcon` step if it reports `Disabled` or `Permissive`. Other systems do not need it.

After you add a secret to a running stack, recreate the container that reads it. A restart does not re-read secrets:
`docker compose up -d --force-recreate portal`. `scripts/preflight.sh` checks the secret files before you start
(it derives the list from `compose.yaml`, so it will flag a missing `browser_token` even if you forget it above).

### Encrypted secret store

Secrets you enter in the browser, such as a GitHub token or a provider API key, are stored in
`DATA_DIR/secrets.json`. Each value is encrypted with AES-256-GCM using `secrets/master_key`.
Values are write-only: once saved, they are never shown again. Each change is recorded in
`DATA_DIR/secrets-audit.log`, without the value.

A key saved in the Provider keys section (under `anthropic_api_key`, `openai_api_key`, or
`meta_api_key`) lives here too, not in plain text; the generic Secrets panel does not show or
change that entry. A key saved before the store existed stays in `DATA_DIR/credentials.json` and
keeps working; saving a new key removes the plaintext copy. Without `secrets/master_key` the
store is off and keys are kept as before.

To change a secret, open the Secrets panel in the global settings and enter the app token.
Changes are allowed for 5 minutes after you enter it. The same re-auth window gates the other
sensitive settings (provider keys, API keys, MCP servers, portal hosts, voice server, per-folder
grants). Grants are per folder: a folder without a grant for a secret simply cannot use the
app-side tools that need it.

**Keep a copy of `secrets/master_key` somewhere off this machine.** Without it, the stored secrets cannot be
decrypted. Anyone who has both the master key and a copy of `app-data` can read the stored secrets.

## Updating

Your chats, folders, settings and keys are kept in the `app-data` volume. Workspace files are kept in the
`workspace` volume. The portal's SSH key and host list are kept in the `portal-state` volume (older
installs may also have a legacy `portal-ssh` volume, imported once into `portal-state`). Updating rebuilds the
containers and keeps these volumes. Secret files are not changed.

Before you update, read [docs/UPGRADING.md](docs/UPGRADING.md) for any steps the new version needs (new secrets,
SSH keys to authorise, changed defaults).

Back up all three volumes before you update:

```sh
mkdir -p backups
for v in app-data workspace portal-state; do
  docker run --rm -v pi-durable-web_${v}:/data:ro alpine tar czf - -C /data . > backups/${v}-$(date +%F).tgz
done
```

Update the code and redeploy:

```sh
git pull --ff-only origin main          # or copy the new files over your checkout
scripts/preflight.sh                    # read-only check of secrets and .env; fix any FAIL first
docker compose up -d --build            # rebuilds the images and restarts the containers
curl -s http://127.0.0.1:8787/healthz   # prints: ok (if APP_BIND is one specific LAN address, use that address instead of 127.0.0.1)
```

Check the running commit with `git log --oneline -1`.

To roll back, check out the previous commit and run `docker compose up -d --build` again. Volumes are kept, but a
newer version may change the data format in a way an older version cannot read. Always take the backup first.

### Published images (optional)

CI is configured (`.github/workflows/publish-images.yml`) to publish signed `app`/`runner`/
`browser`/`portal` images to GHCR (`ghcr.io/angelgarzadev/pi-durable-harness/<service>`) on merges
to `main` (preview tags `main`, `sha-<short7>`) and on `vX.Y.Z` release tags (`X.Y.Z`, `X.Y` +
`stable`, with `latest` kept as an alias; the tag must match `package.json`'s version). You
choose the channel by **which compose file you name** — no `PDW_VERSION` or other `.env`
setting is needed. These commands still run from your checkout — the overrides layer on
`compose.yaml`, and your `secrets/` files and `.env` (`HOST_UID`/`HOST_GID`) stay in place.
Take the volume backup above and run `scripts/preflight.sh` before you pull:

```sh
docker compose -f compose.yaml -f compose.stable.yaml pull      # released builds (:stable)
docker compose -f compose.yaml -f compose.stable.yaml up -d --no-build
# or, for the newest preview builds from main (:main):
docker compose -f compose.yaml -f compose.main.yaml pull
docker compose -f compose.yaml -f compose.main.yaml up -d --no-build
```

After either `up`, verify with `curl -s http://127.0.0.1:8787/healthz` (prints `ok`; use your
specific `APP_BIND` address instead if you set one) — the same check as the local-build update
above.

Published `main`/`sha-<short7>` preview images have been live since the GHCR publish fix (live publish run 48482384598, 2026-12-10; anonymous pull verified by token issuance). The `stable` tag is published by the first `vX.Y.Z` release run. If a pull is denied, build locally as above. To roll back a published-image deploy, check out
the previous commit or tag and build locally as above — backup first either way, since a newer
version may have changed the data format in a way an older version cannot read.

**Host auto-update: implemented, not yet live.** The pieces that remain after pulling images
exist, but no stack can auto-update end-to-end yet:

- `scripts/release-manifest.mjs` builds the release manifest (the four image digests plus
  version/channel/`dataVersion` fields) that both consumers below read.
- `scripts/update.sh` is the host-side updater (it runs **on the Docker host, never inside
  the containers**; the checkout needs `npm ci` done). It verifies the cosign signatures,
  backs up `app-data` and `portal-state` (not the workspace — back that up separately),
  applies `-f compose.yaml -f compose.registry.yaml` with the exact digests, health-gates
  all four services, and rolls back to the previous set on failure. `--dry-run` rehearses
  without touching the stack; `--init-current` bootstraps a stack that predates the
  updater. It covers the full four-service stack only.
- In the app, `UPDATE_MODE=notify` (or `auto`) makes a read-only poll of the manifest and
  **Settings → About** shows the running version and whether an update is available; the
  app never applies anything itself. Applying is the host script's job, gated by its own
  `PDW_UPDATE_MODE=auto`.
- There is no automatic timer any more: updates are applied by hand on the host.
  Either pull the published images (`docker compose -f compose.yaml -f
  compose.stable.yaml pull`, then recreate — or `compose.main.yaml` for the
  `main` channel) or run `scripts/update.sh` yourself: rehearse with
  `--dry-run` on a dev slot first, with `PDW_UPDATE_MODE=notify`, then flip
  to `auto` for the real apply.

The missing link is publishing: the CI job that writes `update-manifest.json` is not on `main`
yet, so the default manifest URLs (the stable GitHub Release asset and the `main` branch
copy) currently return 404 and the notify check finds nothing. Until that job lands and the
owner opts a stack in, keep updating manually as above. Design:
[docs/AUTO-UPDATE.md](docs/AUTO-UPDATE.md); the operator runbook — manifest fields
(`manualActionRequired`, `dataVersion`, `minFromVersion`),
rollback drill, disk pruning, and the `main`-channel soak checklist — is in [docs/UPGRADING.md](docs/UPGRADING.md).

## Running without Docker

Use this only for development. Without Docker, the runner runs on your machine with your permissions. Stop the
Docker stack first (`docker compose down`), so the app port (8787) is free.

Only four secret files are needed in this mode — `anthropic_api_key`, `app_token`, `runner_token`
and `master_key` (see [Secrets](#secrets)). The portal and browser containers do not run this
way: the portal tools stay off, and browser calls report "not configured". `MASTER_KEY_FILE`
enables the encrypted secret store; without it the app still runs, but browser-entered keys fall
back to the plaintext store described above.

```sh
npm ci
mkdir -p data workspace      # the runner requires ./workspace to exist

# App settings. Paths are relative to the repo root.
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
                        └─ tools net ──▶ portal (SSH key + host pins) ── edge/SSH ──▶ your remote hosts
```

| Service | Location | Holds |
|---|---|---|
| `app` | `src/`, `public/` | Web UI, sign-in, model calls, chat storage (`node:sqlite`), the Home Assistant API, web MCP server definitions. Holds the Anthropic key, app token, runner/master/portal tokens. |
| `runner` | `runner/` | Shell and file tools inside `/workspace`, REA, sandboxing, stdio MCP servers (including built-in web search/fetch). Holds the runner and browser tokens only — no API keys. |
| `egress` | `egress/` | The filtered egress proxy: only public addresses on ports 80/443 (plus `EGRESS_ALLOW_CIDRS` ranges) for sandboxed bash and the browser. Holds no credentials and no workspace volume. |
| `portal` | `deploy/portal/` | Remote-machine (SSH) tools: per-host `remote_exec`. Holds the SSH key and host pins, and the portal tokens. No model credentials. |
| `browser` | `browser/`, `runner/browser.ts` | Chromium driven by agent-browser, one session per chat. Holds the browser token only; no workspace volume. |

The app calls the runner over HTTP with a bearer token. The runner refuses any path that resolves outside
`/workspace`, including paths that go through symbolic links, and refuses dangling symbolic links.
Every chat's bash (and stdio MCP servers) additionally get a bubblewrap sandbox: confined chats
see only their folder bound in, orchestrator chats see the whole workspace — always at
`/workspace` or `/workspace/<folder>`, with read-only system paths.

All five containers run as your user ID and group ID (from `.env`, default 1000 — run
`setup-secrets.sh` as yourself so the mode-600 secret files stay readable). Compose runs them
with a read-only root filesystem, no Linux capabilities and `no-new-privileges`, plus a writable
tmpfs `/tmp` (the browser also gets `/dev/shm`). The one exception: the runner adds
`seccomp=unconfined` and `apparmor=unconfined`, which bubblewrap needs to build its sandbox —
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
