# Design

This document records how pi-durable-web is built, the decisions behind it, and what is still open. It is the
reference for developers. For how to run the app, see the [README](../README.md). For the security model, see
[SECURITY.md](../SECURITY.md).

## Goals

A browser UI, served from this host in a Docker container, where you can:

1. Create and list chats, including forks.
2. Send messages and watch the answer stream in live.
3. See tool calls and their output as they run.
4. Steer a running answer, or queue a follow-up.
5. Reload the page or open it from another device and resume the same view.
6. Survive a container restart: unfinished work resumes from SQLite storage.

Non-goals: multi-user accounts, and mobile layout polish.

## Decisions

Each decision is stated with its reason.

- **Model providers: multi-provider via pi-ai** (Anthropic, OpenAI, Meta and others; `src/agent/harness.ts` registers
  e.g. `anthropicProvider()`, `openaiProvider()` and `metaProvider()`). The default model is `claude-haiku-5-5`
  (set with `ANTHROPIC_MODEL`).
- **Credentials: provider keys live in the encrypted secret store** (`master_key` mandatory; see README).
  The Anthropic key from a Docker secret file is one credential path: it is read once at startup by
  `readApiKey` in `src/lib/config.ts` (scoped to the Anthropic path), which requires the `sk-ant-` prefix. It is
  never an environment variable and never logged. A Claude Pro/Max OAuth login was considered and not used.
  Pi's own `~/.pi/agent/auth.json` must not be shared with a second client, because two clients rotating one
  refresh token can break each other.
- **Tools: `read`, `write`, `edit` and `bash`** from `@earendil-works/pi-durable/tools`. They run only in the
  `runner` container, which mounts only the `workspace` volume. The Docker socket and host paths are not mounted.
- **Runner internet access is OFF by default.** Sandboxed bash has no network unless the folder's internet
  switch is on, in which case it goes through the `egress` proxy container (see Per-folder confinement).
  The trade-off is listed under Accepted risks in [SECURITY.md](../SECURITY.md).
- **Front end: plain HTML and JavaScript in `public/`, with no build step.** This keeps the dependency count low.
  React was considered for a richer UI later and has not been started.
- **Transport: WebSocket for the live view.** The server pushes the full conversation view on each change. The
  browser sends `submit`, `steer`, `abort` and settings messages. HTTP serves static files, `/healthz`, and the
  OpenAI-compatible API under `/v1`.
- **Storage: `node:sqlite`** for the Pi Durable session. Chats, folders, settings and secrets are files under
  `DATA_DIR`. A Pi Durable `Harness` is opened on the session database and resumed on start.
- **Network exposure: plain HTTP on all host interfaces by default**, so devices on the LAN can reach it.
  `APP_BIND=127.0.0.1` restricts it to localhost. The app is not meant for the internet.
- **Production: Compose project `pi-durable-web` on port 8787** (per AGENTS.md: the user's live
  instance, owner deploys by hand; agents never touch it). A second, production-shaped stack
  `pi-durable-prod` on port 8790 (`deploy/production.env`, see [PRODUCTION.md](PRODUCTION.md)) is likewise
  owner-deployed and never touched by agents. Development and test stacks use other projects and ports.
- **Pinned versions.** The `@earendil-works/*` family (`pi-durable`, `pi-ai`, `chord`, `pi-mcp`, plus the
  directly-imported `pi-schema`) moves in lockstep — the packages pin each other exactly, so partial bumps
  conflict (1.6.0 → 1.9.0 in PR #149, 1.9.0 → 1.9.1 on `agent/a-pi-deps-extensions-audit`). Pi Durable is
  experimental, and its API changes between releases, so bumps are deliberate, tested changes, never automatic.

## Architecture

**Rule: configuration is set in the web GUI.** A feature that needs settings gets them in the browser, stored in
`settings.json` under `DATA_DIR`. Environment variables are only the default for an install that has never saved
a value, so a saved value (even empty) always wins. The app must not need a restart or a file edit to change them.
Secrets are the exception: they go through the Secrets panel (see Security model), never into `settings.json`.
Examples: git remote (`gitRemoteUrl`), voice servers (`ttsUrl`/`sttUrl`, `src/integrations/audio-settings.ts`). The env-only exceptions
are the ones that must exist before the app starts (listen address, token files, DATA_DIR, runner URL).

```
browser (public/)  --WebSocket / HTTP-->  app container (src/)
                                              |  bearer token
                                              v
                                          runner container (runner/)  -->  /workspace (volume)
                                              | \
                                              |  +--> egress container (filtered proxy)  --> web
                                              |        (browser profile service also proxies via egress)
                                              |
                                          SQLite in DATA_DIR (volume app-data)
```

Server responsibilities (`src/`):

- Open one Pi Durable `Harness` on `DATA_DIR`, and call `harness.resume()` on start.
- Chat list and create (including fork), per-chat view, and settings.
- WebSocket `/ws` for live views, submit, steer and abort. The upgrade checks the session cookie and `Origin`.
- Sign-in with the app token, login rate limiting, and `GET /healthz`.
- OpenAI-compatible `GET /v1/models` and `POST /v1/chat/completions` for Home Assistant (see
  [HOME-ASSISTANT.md](HOME-ASSISTANT.md)).

Front end responsibilities (`public/`):

- Chat list, transcript with streaming answers and tool-call cards, input box with Send, Steer, Attach, Folder,
  Compact, New context and Abort.
- Reconnect after a dropped connection, then reload the view and subscribe again.

## Security model

Requirements:

1. The Anthropic key must not be reachable by the agent.
2. No process runs as root.
3. The agent can only touch its workspace directory.

Design: `app` + `runner` core, split by trust, plus the `egress` proxy and profile-gated `browser`, `runner-android` and `caddy` services (see `compose.yaml`).

- **`app` container.** Runs the Pi Durable harness, the web UI, sign-in and model calls. Holds the Anthropic key and
  the app token. Has no shell tools and no workspace write access.
- **`runner` container.** Runs `bash`, `read`, `write` and `edit`. Holds the runner token only. Has no `/data`, and
  the only mount is `/workspace`. It exposes a small internal HTTP API (exec, read, write) that only `app` can reach,
  on the `tools` network.
- The harness uses a custom `ExecutionEnv` (the Pi Durable `env` option) that forwards tool calls to the runner. The
  agent's tools run in `runner`, and the app token never enters `runner`.

Hardening, for both containers:

- Non-root: both containers run as the invoking host user's uid and gid (build args `APP_UID` and `APP_GID`, from
  `.env`, written by `scripts/setup-secrets.sh`). Secret files stay mode 600 and owned by that user. Isolation between
  `app` and `runner` comes from separate containers, not from separate uids. No `privileged`, no `--pid=host`, no
  `--network=host`.
- `cap_drop: [ALL]`, `security_opt: [no-new-privileges:true]`, and a read-only root filesystem. Only `/tmp` and the
  volumes are writable.
- No Docker socket and no host paths, apart from the named volumes. Membership of the host `docker` group is
  equivalent to root on the host, so the socket is never mounted.
- Runner path checks: every path is resolved and anything outside `/workspace` is refused. Symbolic links are
  followed.
- The `app` port is published on `${APP_BIND:-0.0.0.0}`.

Known limits:

- The app token is in `app`'s process memory while it makes requests. A bug in `app`, or a future shell tool added to
  it, could leak it. Keep `app` free of general-purpose tools.
- Every chat's bash runs inside bubblewrap with its own network namespace (workspace-scope and Unfiled chats included). Sandboxed bash has no network unless the folder's "internet" switch is on, in which case it goes through the egress container's filtered proxy (`egress/`, reached via a unix socket relayed by the runner). The token is not in the runner or the egress container, so it cannot be sent out, but workspace contents could be on chats with internet on.
- Anything written to `/workspace` is visible to any later process that mounts that volume.

## Per-folder confinement (agent_b)
A chat in folder F may only read, write, stage and run commands under /workspace/F, unless the folder's scope is "workspace", in which case it may use the whole /workspace (the parent and every subfolder). Each folder also has an "internet" switch (default off). The app sends the scope on every runner call as the `x-confine` JSON header ({folder, orchestrator, internet} — `orchestrator: true` means workspace scope), read live per call so a change applies at the next tool call. The runner is the enforcer: `runner/confine.ts` decides, and `insideWorkspace` in `runner/server.ts` applies it per request through AsyncLocalStorage. A malformed scope is refused with 400, never widened. Every chat has a folder: chats created folderless are filed under Unfiled (`chat-<id>`) by the startup migration.

Two layers, both in the runner:

1. **Path check (file tools, staging, MCP cwd, exec cwd).** Every resolved path must sit under the scope root; symlinks are followed (`runner/confine.ts`). Workspace scopes check against the whole-workspace root instead.
2. **bubblewrap sandbox (bash and stdio MCP servers, for every chat).** `runner/sandbox.ts` builds a bwrap argv where the only workspace path that exists inside the namespace is the chat's own folder bound at `/workspace/<folder>` (folder scope) or the whole workspace bound at `/workspace` (workspace scope) — the same names the file tools and the model's location line use. System dirs are read-only, `/tmp` is a private tmpfs, pid/ipc/uts/net namespaces are unshared, and there is no `/proc`. If bwrap is missing or its startup probe fails, bash and stdio MCP servers for any chat are **refused** (fail closed), never run unsandboxed. Stdio MCP servers always run in the sandbox (security audit D1).

**Network in the sandbox (security audit D2).** The sandbox always gets its own network namespace (`--unshare-net`), so it has no route to the container networks (app, runner). A folder with `internet` on gets a filtered egress path instead: the egress container's proxy (`egress/`) is reached through a unix socket relayed by the runner, that socket directory is bound into the sandbox, and a small bridge inside the sandbox turns `127.0.0.1:3128` into that socket. A chat with internet off never gets the bind and has no network at all from bash.

Limits: a workspace-scope chat's sandbox binds the whole workspace, so its bash can read anywhere in the workspace volume (but still nothing outside the bind, and no network unless internet is on). Inside a sandbox, commands can still do anything the bound folder and the read-only system dirs allow — the sandbox is a folder boundary, not a per-command policy. The sandbox hint (`sandboxHint` in `runner/sandbox.ts`) tells the model when a path failed because it is outside its folder, instead of looking like a missing file.

## Remote machines (SSH in the app)

Trust boundary: SSH runs locally in the app (Phase 4 removed the separate portal service; see NOTES
P0–P5 for the earlier design). The model can run commands on any SSH host the user configures,
because each host is exposed to chats as its own MCP server `ssh-<host>` with the tool `mcp__ssh-<host>__remote_exec`. This is a much larger reach than the
runner, which only sees `/workspace`.

- `app` container: SSH runs in this process (no separate SSH service and no SSH tokens). The SSH private
  key lives in the app's encrypted secret store as single-line base64 under `ssh_private_key`; host
  pins and strict-host-key-checking flags live in `DATA_DIR/ssh/hosts.json`. Commands run locally via
  `src/secrets/ssh-exec.ts` with strict fingerprint pinning: the presented host key must match the pin. The
  browser and the model never receive the private key; the panel reply carries only the public key
  and fingerprints.
- Legacy import: on startup the app imports the old portal volumes once, from mounts `/portal-state`
  (`hosts.json`) and `/portal-legacy` (`hosts.yaml`, `known_hosts`, `id_ed25519`), writing the marker
  `DATA_DIR/ssh/imported.json` so later startups are a no-op (same key, so existing `authorized_keys`
  stay valid). The old volumes are never deleted by the import.
- Host keys are pinned. A host is added only after its scanned fingerprint is typed back by the user, and the
  server compares it with the scan (single use, 10-minute expiry). `hosts.json` holds only pinned keys.
- Key creation, host add/remove need a fresh app token (same 5-minute window as Secrets). Replacing the key breaks
  every host that trusts the old one, so it asks for confirmation.
- Audit: `DATA_DIR/portal-audit.log` records host add, host remove and keygen (no key material).
- The model can call only `remote_exec` on each `ssh-<host>` server; tests/portal-mcp.test.ts checks
  that the host is fixed in the server and no other tool is exposed.
- Per host: the app's host list (`DATA_DIR/ssh/hosts.json`, also shown by the panel) becomes one MCP server per host, `ssh-<host>`.
  The host is fixed in the server (the model's schema has no `host` argument). Each server toggles per folder like the
  other MCP servers (`enabledMcp` allowlist in `workspace-config.json`; a new folder starts with `[]`). The host list is
  refreshed when the panel adds or removes a host. Tests: tests/ssh-hosts.test.ts.
- Current setting (user decision): full access, no command policy. Restricting commands is a later step.

Known limits:

- Anything the model runs on a configured host runs as the SSH user of that host. Use a non-root login and limit it on
  the host itself.
- `hosts.json` in the data dir is the host list. Live add/remove in the panel updates the `ssh-<host>`
  servers in the app without a container restart.
- SSH connections are made by the app container, so a configured host must be reachable from it.

## Feature status

Done:

- Model and context-limit settings.
- Manual and automatic compaction.
- Steer (`whenBusy: "steer"`), which joins after the current tool step.
- Fork from a message ("branch from here").
- Reset with optional handoff ("New context").
- Multiple chats, with a sidebar, newest first.
- Maximum tool rounds per run (`maxTurns`, default 50, range 1 to 500).
- Folder uploads, with all-or-nothing staging (see [README](../README.md#folders-and-uploads)).
- Keep going: a per-chat loop that continues until the answer ends with `DONE`.
- Answer review: an optional second model check per chat, with at most one retry.
- Web search/fetch through the `pi-web-access` package: defined in `src/integrations/web-search.ts`, executed in the runner sandbox (not in the app container).
- REA (`rea-agents@7.0.0`, `src/integrations/rea.ts`): static JavaScript/Electron analysis as a runner stdio MCP server named `rea`. Opt-in per folder via `enabledMcp` (off by default, legacy folders off); 14-tool JS allowlist of 274 (CLI-only `analyze`/`capabilities` are not MCP tools and are not listed), 10-min per-call timeout, `HOME=/tmp/rea-home`, no internet. Evidence ids render as a transcript badge.
- Android (`iksnerd/adb-mcp@0.25.0`, `src/integrations/android.ts`): Gradle build/test as a runner stdio MCP server named `android`. Opt-in per folder via `enabledMcp` (off by default, legacy folders off); 14-tool Gradle allowlist of the 81 tools adb-mcp advertises (device/emulator/ADB tools excluded — v1 is build-only), 10-min per-call timeout, `HOME=/tmp/android-home`, `ANDROID_HOME=/usr/lib/android-sdk` (JDK 17 + SDK pinned in the runner image), internet on for Gradle dependency downloads. Trust boundary: a Gradle build runs the project's build scripts and downloads dependencies, so only enable it for projects you trust to build.
- MCP servers from `DATA_DIR/mcp.json`. Local programs run in the runner. Remote URLs are reached from the app.
- Encrypted secret store with a browser panel (see [README](../README.md#encrypted-secret-store)).
- OpenAI-compatible API for Home Assistant voice, with API keys created in the web app. Voice tool use is off by default.
- Voice chat through audio.cpp servers (`AUDIO_TTS_URL`/`AUDIO_STT_URL`, else the legacy `AUDIO_URL` for both;
  per-service saved values win over the env defaults): browser mic to transcript in the message box, and read-aloud
  of replies. Only the app container talks to the audio server; the runner never sees audio. See
  [README](../README.md#voice).

Known gaps:

- A run stopped by the turn limit is stored as submission status `unanswered` with reason `turn_limit`. The browser
  does not yet show a notice for it.
- Steer is verified as accepted, but a steer sent during a multi-step run is not yet covered by an automated test.

## Open questions

1. **Rootless Podman instead of Docker.** Rootless Podman would also remove the root-equivalence risk of the `docker`
   group. Podman is installed on the development host. Not yet chosen.
2. **Notice for the turn limit in the browser.** Planned. See Known gaps.

## Approval-gated git push

Status: implemented (`src/git/git-push.ts`, `src/git/push-approval.ts`, wired in `src/agent/harness.ts`). The app is reachable only on the LAN.

- The runner gets a `github_push` tool and never sees a credential. It runs `git bundle create` over the requested refs in
  `/workspace`, and sends the bundle to the app over the internal `tools` network.
- The app holds the GitHub token (in the secret store), has `git`, and has egress through `edge`. It does not mount
  `/workspace`. The bundle is the only thing that crosses the boundary.
- Policy, enforced by the app: one configured repository (`origin`), branch `main` by default, no force-push, no
  deletes, and no tag or branch creation unless listed.
- Approval page: the app shows the commit list (hash, subject, author), the changed file names (added, modified,
  deleted) and the target branch. The user clicks Approve or Reject. Nothing is pushed without that click.
- On approval, the app unpacks the bundle into a scratch directory, runs `git push origin <branch>` with the token,
  and deletes the scratch copy. It returns the result to the runner and the chat. The token is never written to the
  bundle, the logs or the transcript.
- Failures (authentication, rejected non-fast-forward) are reported as they are. Nothing is retried automatically.

## Planned: moving secrets out of Docker secret files

Status: the encrypted secret store and its browser panel are built. The browser-entered Anthropic key is now kept
in the store (`LayeredCredentialStore` in `src/secrets/credentials.ts`); older plaintext keys are still read and are
replaced on the next save. Not yet done:

- The Docker secret stays as the fallback until the store has been verified on each host.
- Removing the Docker secret files from `compose.yaml` after that.

The store encrypts each value with AES-256-GCM, using a 32-byte master key on the host (`secrets/master_key`, mode 600).
The master key protects backups and copies of the volume. It does not protect against code running inside the app,
which needs the key anyway. Changing a secret requires re-entering the app token within the last 5 minutes. Every
change is logged (name, time and outcome), never the value.

## Answer review

Implemented in `src/agent/review.ts`, with `src/agent/keep-going-hook.ts` as the hook point.

- The check uses Pi Durable's `onYield` hook on the generation task. If the reviewer rejects the answer, the model
  gets the reviewer's notes and answers again.
- The reviewer is a separate call. It returns `PASS` or `FAIL` with notes. The verdict is read from the first word.
- Settings are per chat: review on or off, and an optional reviewer model. When no reviewer model is set, the chat's
  own model is used.
- The review result appears in the transcript.
- At most one retry per user message. The retry is not reviewed again. Reviewer tokens count toward cost, and
  `maxTurns` still applies.

## Per-project secret grants (user m01438) — implemented

Status: implemented (`src/secrets/secret-grants.ts`; re-auth + audit enforced when grants change). The conversation-id question below is resolved: tools get the folder via `api.conversationId` (see "Decided" section).
- Secrets stay one global list (src/secrets/secret-store.ts). "Project" means a chat folder (/workspace/<name>, src/folders/chat-folder.ts).
- A grant is (folder, secret name). New folders get no grants. Stored in DATA_DIR/secret-grants.json as { [folder]: string[] }.
- Changing a grant is security-relevant: it needs the same 5-minute app-token re-auth as secret edits, and it is audited (auditSecret, action "grant" / "revoke").
- The Secrets panel gets a folder picker; the list shows each secret with a checkbox for that folder.
- Enforcement: only app-side use exists (git push, github_repo_token). The push tool checks the grant for the chat's folder, resolved via `api.conversationId` -> chat folder.
- Decided no (user, 2026-12-05): granted secrets are NOT exposed to bash tool runs. Nothing currently depends on it; the secrets panel grants do not reach bash. Revisit only with a new explicit decision.
- Previously: exposing granted secrets to bash tool runs (as env vars). Any granted secret would then be readable by the model via its own commands, so this is opt-in only if the user confirms.

## Decided (user m01478): grants for app-side GitHub tools
- B: refuse, do not hide. Tool stays visible; a call without a grant returns "This folder has no access to <secret>. Ask the user to grant it under Secrets."
- Scope: GitHub only. Tools: github_read (reads, no approval), github_push (existing, approval card), github_write later (approval card).
- Badge: a folder with grants shows a small list of active tools in the chat header or folder info.
- Bash and model-visible secrets: NOT built (user m01460).
- Tool gets folder via api.conversationId (pi-durable types.d.ts:233) -> chatFolders.
