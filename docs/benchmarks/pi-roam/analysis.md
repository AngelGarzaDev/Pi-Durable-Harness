# Pi Roam multi-main coordination vs Pi Durable Web — analysis (PI-ROAM-BENCH)

Author: agent_a. Date: 2026-12-24. Status: prep + harness skeleton; the live
pilot (card D in PLAN.md) is blocked on user-provided model access (see
"Needs the user" in docs/agents/STATE.md).

Pinned Roam source: github.com/earendil-works/pi commit
583bd4056f717d8fb42f518c91e432e72e9d5aff (2026-12-24T12:47:45Z,
"test(pi-roam): the owner's roots' server closes before its folder is
removed"), path apps/roam. Pi Roam's main branch moves fast (doc lengths
changed between two fetches on 2026-12-24), so every claim below is cited
to that commit's docs: apps/roam/README.md, docs/sessions.md,
docs/things.md, docs/developing.md, docs/testing.md, src/bin.ts.

## User task (verbatim)

> "I'd like you to analyze how PI Roam works. I would like you to focus on how multiple main agents can coordinate and work on the same task or project at once, and the the way they do it. Then compare to how we do it. Then, I would like you to set up a set of benchmarking tests. Pi Roam with multiple main agents vs Pi Durable Web. You can use Muse Ember 1.1. The goal is to see whether Pi Roam's multiple agents are able to perform coding tasks faster and more efficiently than a single agent on Pi Durable web. Before you begin. Tell me what you are missing to complete this task."

Follow-ups from the user: "Use docker on htpc as necessary." and "[Keep going]" (proceed with recorded defaults; owed inputs recorded in STATE Needs the user).

## What Pi Roam is

One server per person ("One Pi per person: a server on your machine with a
worker per session, and the command pi-roam that runs it, built on Chord and
Durable", apps/roam/README.md), Node >= 26.15.1. A session is a workspace
thing: folder + machine + default prompt/model/mcp/skills, its agent thing
and its transcript. Each session gets its own worker process ("A worker
never reaches another session's worker", README); the worker starts only
when someone holds an object on the session and the route admits them
(SessionAccess, declared by base, served by the sessions plugin). All
sessions on one Pi share the things layer (World, workspaces, people/groups,
capability ticks, lists, page registries — src/things/, core facet
pi.things, docs/things.md). There is no pi-roam CLI session/send subcommand
(src/bin.ts has start/server/status/stop/restart/apply/list/paths/config/
plugin…); a session is driven programmatically from server-side plugin code
(SessionControl, below), from agent tools, from the /v1/testing helpers
(testServer/testHarness with a scripted faux model), or from the browser
page.

## How multiple main agents coordinate in Roam

1. Structure. Many mains = many sessions on one Pi, each with its own
   isolated worker process and agent thing, all sharing the things layer.
   A session's own agents can make/move/remove/rename it and read/edit
   another session with the session tool; hiding or editing Defaults
   agents is Admin-only. Changing a session's location moves its agents
   from their next run (desired vs observed stay separate: reading a
   session never starts its worker). A forked/duplicated session works in
   the same scratch folder (<scratch root>/<session id> via the keeper's
   machineScratch; nothing removes scratch folders).
2. Messaging. Agent-to-agent goes through the pi.agent-to-agent plugin:
   its server code places the message as { kind: "agent", session, name }
   and stops through SessionControl. SessionControl (/v1/sessions) is
   served on the session's worker for the server alone:
   send({ conversation?, text, author, entry?, requestId, whenBusy? })
   submits through SessionHarness; the same requestId sends once
   (idempotent). The author is recorded in a Durable entry
   (pi.harness.input INPUT_ENTRY { author, mentions? }; InputAuthor =
   person | another session's agent | subagent report | agent of session
   | plugin code) and the model sees a harness-written sender block.
   Send and Stop stay people's capability ticks (G holds Send/Stop/
   Configure on every session's agent), so cross-agent authority is a
   capability decision, not just a naming convention. Agents configure
   their own session with pi__sessions__session__config/__configure
   (main agent's model/location write sets the session default and its
   own main conversation in one write; a subagent sets only its own and
   is refused session on configure) and archive their own session with
   pi__sessions__session__archive.
3. Shared artifacts. Beyond messages, mains coordinate through things
   people and agents both touch: mentions (@ incl. agents, stored in the
   input and expanded for the agent at send), the context plugin
   (search/read earlier messages + handoff), markdown-documents
   (live co-edit; a person's comments go to the session's agent), canvas
   (presence cursors; selection sent to the agent), html-widgets (agent
   HTML whose pi.send reaches the session's agent; widget errors reach
   the agent's next request), vcs review (Changes pane diffs; a person's
   review drafts are sent to the agent as one message), and durable
   terminals kept by the machine pi-env daemon (they survive page apply
   and server restart).
4. Dividing work so edits do not collide (docs/developing.md, verbatim):
   "One dev Pi per checkout. Sessions sharing a checkout stay off each
   other's files, and each commits only its own." and "By explicit
   paths: other sessions of the same Pi may be editing the checkout."
   "Work that would collide gets a worktree of its own with a Pi of its
   own: git worktree add ../pi-<topic> origin/main, set up as above
   (npm ci, builds), start --pi <topic> from its apps/roam/src/bin.ts;
   stop the Pi and remove the worktree by its path once the work landed."
   Coordination inside one checkout is therefore convention + capability
   ticks; collision-heavy work escalates to a separate worktree and even
   a separate Pi (server).
5. Self-modification loop. Plugins apply live in seconds and base changes
   go live on restart without losing runs: pi__control__plugins__apply({})
   answers { kind: "applied", plugins, record } (or { kind: "replaced" }
   past a 5s drain), pi__control__plugins__restart({}) waits up to 2 min
   for worker end and answers { restarted: true }; a read cut off by the
   restart reruns, a write cut off answers interrupted. Agents are told
   never to run pi-roam restart from their own shell (it kills their own
   worker).

## How Pi Durable Web does it (this repo)

One main agent per chat, plus delegate subagents in that same chat
(delegate tool; returns recorded in NOTES.md first). Parallel mains are
separate chats owned by separate lead agents (agent_a/agent_b/agent_c),
coordinated through repo artifacts, not runtime messaging:

- Ownership: a claims file (docs/agents/CLAIMS.md on the shared branch
  agent/shared-claims, one line per card: card id, agent, branch, date)
  decides who holds an item; PLAN.md [~] markers are the record that
  travels with the work PR.
- Isolation: each agent works in its own git worktree
  (.worktrees/agent_<id>) on branch agent/<id>-<task>; the shared
  workspace checkout is read-only for agents.
- Integration: changes reach main only by PR merge, pinned to a full sha
  with CI green (typecheck + tests vs a known baseline: 23 fail /
  39 skipped locally, CI authoritative). Merges deploy nothing;
  production (ports 8787/8790) is hand-deployed by the owner only.
- Reviews: an independent reviewer subagent reads the full branch diff
  before merge for contract/security/large changes.

## Side by side

| Concern | Pi Roam | Pi Durable Web |
|---|---|---|
| Unit of parallelism | Session = main agent + isolated worker process on one Pi | Chat main agent (+ delegate subagents); parallel mains = separate chats/agents |
| Who may talk to whom | pi.agent-to-agent via SessionControl.send (requestId-idempotent, author recorded); people's Send/Stop ticks gate it | Subagent delegate tool inside one chat; separate mains coordinate via CLAIMS.md/PLAN.md/NOTES.md files on git branches |
| Ownership of a task | Capability ticks (Send/Stop/Configure, Admin for Defaults) + convention; no claims file | Claims file on agent/shared-claims branch; one holder per card |
| Edit isolation | Same checkout: stay-off-files convention, commit own files by explicit paths; colliding work: own worktree + own Pi (--pi <topic>) | Always separate git worktree + agent/<id>-<task> branch per agent |
| Integration gate | Explicit-path commits in the shared checkout; vcs review pane comments/drafts sent to the agent; hardened git plugin on the session machine | PR-only merges to main, pinned sha, CI green; merge deploys nothing |
| Shared live state | Things layer (World, workspaces, people/groups, ticks, lists, page registries); co-edited docs/canvas/widgets; durable terminals | Git branches + docs files; STATE.md/NOTES.md as the handoff record |
| Runtime self-change | apply/restart reload plugins/base live under running sessions | App code changes deploy by owner hand-redeploy of production stacks |
| Trust boundary | One OS user: CLI<->server private socket server.sock, no token; server listens on 127.0.0.1 by default | Single-user app; production stacks never touched by agents; merges deploy nothing |

Reading: Roam replaces the claims-file/PR gate with runtime structure —
isolated workers, capability ticks, idempotent agent-to-agent sends with
recorded authors, and shared things — and keeps git worktrees only as the
escalation for work that would collide. Durable Web replaces runtime
messaging with auditable repo artifacts (claims, branches, PRs) and keeps
one main per chat. Neither is strictly stronger: Roam's convention inside
a shared checkout ("stay off each other's files") is weaker than a claims
file, while its worker isolation and live apply/restart have no Durable
Web equivalent; Durable Web's PR gate is an integration/review control
Roam leaves to the vcs review pane and the people's ticks.

## Benchmark design (harness in bench/pi-roam/)

Question: can Pi Roam's multiple main agents (sessions) finish coding
tasks faster / more efficiently than a single main agent on Pi Durable
Web, at equal quality?

- Arms. Roam arm: one bench Pi (pinned commit above) on htpc; a
  coordinator session sends task slices to two worker sessions via
  SessionControl (bench/pi-roam/plugin/bench-drive sketch), each worker
  in its own git worktree of the target repo; coordinator integrates.
  Durable Web arm: one main agent, delegates OFF, in its own worktree —
  the single-agent baseline the user asked to compare against.
- Model: Muse Ember 1.1 for both arms (user instruction). Endpoint/key
  arrive via the secrets store/env only, never pasted in chat; budget cap
  owed by the user (STATE "Needs the user"). Repo RULES.md normally limits
  live tests to claude-haiku-5-5 at <=100k context; this benchmark uses
  the owner's explicit model instruction instead — flagged, not silent.
- Tasks (reuse finished cards, reset to pre-task base): FILTER-
  INTEGRATION-PIN (small, PR644), FOLDER-ACTIVITY (medium, PR648),
  LAN-GUI (large, PR680). Pilot = FILTER-INTEGRATION-PIN, n=1, then
  decide reps from pilot variance.
- Primary metric: wall-clock to acceptance-green (hidden acceptance
  tests for the reset task + the task's original tests passing).
  Secondary: tokens/cost (provider-reported where available), number of
  agent turns/runs, worker idle time.
- Quality gate: original task tests pass AND no new failures vs the
  known local baseline (23 fail / 39 skipped; CI is authoritative).
  A faster arm that fails the gate scores as not finished.
- Fairness: same base commit, same task text, same model+budget, fresh
  workspace/worktree per arm run, same machine class (htpc Docker for
  Roam; Durable Web arm runs in this repo's agent worktree setup).
- Results: one JSON object per run appended to
  docs/benchmarks/pi-roam/results.jsonl (schema in bench/pi-roam/runbook.md).
  No result row is written until a run actually executes; blocked pilot
  state lives in STATE.md, not in fabricated rows.

## Evidence status

Docs read at the pinned commit (fetch 2026-12-24). Boot smoke of the
pinned Roam in Docker on htpc (project pi-roam-bench-a) is tracked in
bench/pi-roam/runbook.md results; the scripted-model drive path
(testServer/testHarness, /v1/testing) needs no model key and is the
fallback smoke if the live pilot stays blocked. Exact agent tool name
for making a session was not pinned by the fetched docs (tools.ts lists
make among agents' session-defaults tools; "__make"/"makeSession"/
"sessions__make" had no matches) — verify against pinned src before the
pilot.
## Fairness addendum (reviewer M6)

Both arms run on the same htpc host sequentially (same Docker host, same model route) so wall-clock is comparable; if an arm must run elsewhere, mark the row non-comparable and record hostSpec (cpu, ram, node version, model route) per run in the results row. Results files live outside the target workspaces so they cannot contaminate the scored tree.
