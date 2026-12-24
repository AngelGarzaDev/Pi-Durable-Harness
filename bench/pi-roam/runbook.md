# Pi Roam benchmark harness runbook (htpc Docker)

Author: agent_a, 2026-12-24. Card PI-ROAM-BENCH in docs/agents/PLAN.md.
Pinned Roam commit: 583bd4056f717d8fb42f518c91e432e72e9d5aff
(github.com/earendil-works/pi, apps/roam). Permission: user said "Use
docker on htpc as necessary." Everything here runs under the single own
project pi-roam-bench-a on htpc; production stacks on this host
(pi-durable-web:8787, pi-durable-prod:8790) and the htpc llama_cpp stack
(port 9931) are never touched. Ports: host 18787 -> container 8799.

## 0. Defaults assumed pending owner adjustment (STATE "Needs the user")

- Project pi-roam-bench-a, host port 18787 on htpc, image node:26 (pull).
- Durable Web arm: single main agent, delegates OFF.
- Results file: docs/benchmarks/pi-roam/results.jsonl in this repo.
- Model Muse Ember 1.1 both arms; endpoint/key via secrets store/env on
  htpc only (never pasted in chat); budget cap owed by owner.

## 1. htpc setup (own dir + own project only)

On htpc (user piagent; docker via sudo -n docker):

    sudo -n docker pull node:26
    # image digest recorded 2026-12-24: sha256:92161bd46fb90ae229ff170d73c37f231bb152f52d2264b72b8ac5d00c760f21
    mkdir -p ~/pi-roam-bench-a
    cd ~/pi-roam-bench-a
    git init pi && cd pi
    git remote add origin https://github.com/earendil-works/pi.git
    git fetch --depth 1 origin 583bd4056f717d8fb42f518c91e432e72e9d5aff
    git checkout FETCH_HEAD

Build deps in a detached named container (RULES.md pattern for long htpc
runs: docker run -d --rm --name <slug>-run, then poll logs; never
setsid/nohup &), mounting the same checkout:

    sudo -n docker run -d --rm --name pi-roam-bench-a-build \
      -v ~/pi-roam-bench-a/pi:/src/pi:z -w /src/pi node:26 \
      bash -lc 'npm ci --ignore-scripts && npm run hydrate:model-data && npm run build'
    sudo -n docker logs -f pi-roam-bench-a-build   # poll to completion

pi-env daemon: packages/env build:daemon needs cargo (absent on htpc).
Either set PI_ROAM_PI_ENV_DAEMONS to released pi-env binaries, or accept
the documented partial mode (Linux This device partly works without the
daemon; terminals plugin needs it). Record which mode the smoke used.

Boot (foreground server; supervisor-less smoke):

    cd ~/pi-roam-bench-a   # with bench/pi-roam/compose.yaml copied here
    sudo -n env ROAM_SRC="$HOME/pi-roam-bench-a/pi" docker compose \
      -p pi-roam-bench-a up -d roam
    curl -s http://127.0.0.1:18787/ | head -c 200   # page smoke

Evidence (2026-12-24, agent_a): build5 logs ended BUILD_EXIT:0
(npm ci --ignore-scripts && hydrate:model-data && build; coding-agent
bundle 93 files). Two htpc lessons, both required (build as uid 1002 with HOME=/tmp; boot as the image node user): (1) SELinux — bind
mounts under /var/home/piagent are label-denied, so :z is mandatory on
the source bind (builds 1-4 died with npm EUSAGE downstream of
unreadable package-lock.json); (2) run as the image `node` user, not a
bare uid — Roam calls os.userInfo() at boot and a bare --user 1002:1002
has no passwd entry (uv_os_get_passwd ENOENT). Boot smoke: foreground
`server --pi bench --port 8799 --host 0.0.0.0` answered status
{kind:running, port:8799, version:1.11.0, workers:[]} and logged
“Pi Roam on …/.local/share/pi/pis/bench, port 8799 on every IPv4
interface (0.0.0.0)”. GET / and /_pi-roam/ on 127.0.0.1:18787 and
localhost:18787 both returned 403 Forbidden — page admission needs a
signed-in owner session; the printed owner link was NOT followed or
recorded (it carries a sign-in token). pi-env daemon mode: NOT set
(PI_ROAM_PI_ENV_DAEMONS empty) — documented partial mode; terminals
plugin needs the daemon, session boot did not.

## 2. Driving sessions (no CLI send subcommand exists)

- Live drive: bench plugin server code calls SessionControl.send
  (plugin/bench-drive/server.ts sketch — verify names against pinned
  src/api/v1/sessions before first use) with a unique requestId per task
  slice; completion + timing come from the harness input entries / run
  state surfaced by the plugin, not from the pi-roam CLI.
- Keyless smoke: /v1/testing testServer + testHarness scripted faux model
  (apps/roam/docs/testing.md) inside the node:26 container:
  npm test -- <bench test files> from apps/roam (never node --test).

## 3. Pilot protocol (n=1, FILTER-INTEGRATION-PIN)

1. Reset a fresh copy of this repo (AngelGarzaDev/Pi-Durable-Harness) to
   the pre-task base of PR644 in two fresh workspaces (roam-ws, durable-ws).
2. Roam arm: coordinator session slices the task to two worker sessions
   (separate git worktrees), integrates; clock stops when hidden
   acceptance tests + original tests pass.
3. Durable arm: one main agent, delegates off, same task text/model.
4. Append one JSONL row per arm to results.jsonl:
   {card, arm, roamSha|null, baseSha, model, startedAt, endedAt,
    wallSeconds, tokensIn, tokensOut, costUsd|null, runs, turns,
    acceptancePass, originalTestsPass, newFailuresVsBaseline, notes}
   Nulls stay null when the provider does not report a number; never
   estimate silently.

Blocked until owner supplies: Muse Ember 1.1 endpoint + key location
(secrets store/env on htpc) and a budget cap. Pilot timing budget and
results-location confirmation likewise owed (STATE "Needs the user").

## Results schema addendum (reviewer M6)

Each results.jsonl row also records: hostSpec, workerIdleSeconds (time all session workers were idle before completion was declared), tokensBySession (per-session token counts where the provider reports them), runs and turns definitions (a run = one SessionControl send to its idle transition; a turn = one model round-trip inside the run). Write results outside the target workspaces.

## Teardown

After a pilot or failed run: stop and remove only pi-roam-bench-a containers (filter by the pi-roam-bench-a name prefix), never run compose down with the volume flag on shared names, and keep the pinned checkout, bench-home, and node:26 image for the next run unless the user says otherwise. bench-home holds owner-session state (sign-in tokens); treat it as secret-bearing state and never commit or copy it into the repo.
