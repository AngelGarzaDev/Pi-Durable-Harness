# Standing rules

Every rule still in force, mined from `docs/agents/NOTES.md` (WF-1, 2026-12-19, agent_a) and `docs/agents/WORKFLOW.md`. Each line carries its source. `NOTES.md:L<n>` citations use the PRE-SPLIT NOTES.md numbering (WF-3 split 2026-12-19); the cited lines now live, in original order, in `docs/agents/archive/NOTES-2026-11.md`, `docs/agents/archive/NOTES-2026-12a.md` or the kept `docs/agents/NOTES.md` — grep the quoted rule in those files to find it. A replaced rule keeps only its newest version, marked `replaces …`. Anything whose currency could not be told is under "Unclear — ask the owner", not dropped. Read this before starting work; `WORKFLOW.md` is the procedure, this file is the rules behind it.

## Credentials and git

- Never run GitHub `git push|fetch|pull` without a one-off `/tmp` askpass script (`chmod 700`) and `GIT_TERMINAL_PROMPT=0 timeout 120 …`; delete the script after; if it still prompts/fails, stop, record in STATE.md, and do not retry another prompt method (2026-12-05; `NOTES.md:L753-L756`, replaces `NOTES.md:L442`).
- Never print secret values or put a token in a tool call; scripts read secrets in-process from file, and temp scripts are removed afterwards (`NOTES.md:L92`, `NOTES.md:L844`, `NOTES.md:L2156`).
- In-app git push: token only in per-command env (`extraheader`), never argv/file/log, redacted from errors; nothing can push until `GIT_REMOTE_URL` is set on purpose (`NOTES.md:L406`).
- `secrets/github_repo_api_key` may be used for PR/issue writes, not only pushes, but never for anything outside this project's GitHub repo API (2026-11-28 user m02154).
- Keep the runner credential-free by design; never add secrets to it (`NOTES.md:L113`).
- Never print or commit web/provider keys (they live in `DATA_DIR/web-access`; provider API keys are stored encrypted only) (`NOTES.md:L316`, `NOTES.md:L1046`).
- Secrets stay mode 600 with containers running as the host uid (the earlier chmod-644 approach is superseded); hand-created secrets on this SELinux host need `container_file_t` (`chcon`, check `ls -Z secrets/`) (`NOTES.md:L74`, `NOTES.md:L553`).
- GitHub pairing stores secret names only in `github-repos.json`; tokens stay in the secret store. An explicit repo without pairing fails closed; the legacy unpaired `github_repo_token` fallback is unchanged; the folder grant is checked for the resolved secret name (`NOTES.md:L2535`, `NOTES.md:L2555`).
- Never stage untracked reports/pre-existing untracked files; never `git add -A`; stage named files only (`NOTES.md:L1813`, `NOTES.md:L1977`, `NOTES.md:L2066`, `NOTES.md:L2540`).
- NOTES.md and STATE.md changes go through a PR, never left uncommitted (2026-12-05 user m00054; `NOTES.md:L1022`).
- One shared login token (`tokenFile`, default `/run/secrets/app_token`) for all users/browsers; no per-user accounts (`NOTES.md:L2295`).
- Stdio MCP servers run inside the same bwrap sandbox as bash, fail-closed if bwrap is missing (2026-12-05 user m00889; `NOTES.md:L1073`).

## Testing

- Run `npm run typecheck && npm test` and pass them before committing steps, opening/merging PRs (2026-12-02 user m01090; `NOTES.md:L526`).
- Local exception: in a chat container without `/proc` the pinned typecheck panics; there the authoritative verification is a fresh clone in Docker `node:24` / CI — local targeted runs count as a local gate, never as the authoritative full run (`docs/agents/WORKFLOW.md` rule 5 exception; `NOTES.md:L2387`, `NOTES.md:L2549`).
- Always read the pass/fail counts before committing; a `| tail` pipeline can mask a failing exit code (`NOTES.md:L1760`).
- Do not weaken or delete tests to get green; fix the test properly or replace coverage when a feature is removed (`NOTES.md:L695`, `NOTES.md:L611`).
- Allocate test ports via `await freePort()` (OS-assigned), never fixed/random overlapping ports (`NOTES.md:L695`).
- Every new `public/*.js` module must be added to `PUBLIC_FILES` in `src/server.ts` (static-files test enforces it) (`NOTES.md:L413`).
- Test with the real Host name and make probes run the exact production argv, not a simplified fixture/probe (`NOTES.md:L490`, `NOTES.md:L745`).
- Full suite: no new failures beyond the known container/bwrap baseline (22 named fails recur; skip counts drift 31–36) (`NOTES.md:L1810`, `NOTES.md:L1923`, `NOTES.md:L2452`).
- Tests never touch the network and openHarness has no faux-provider seam (faux providers exist for direct-Harness fixtures): prove patch-chain equality at the builder/store seam instead of driving a live WS patch needing a model turn (`NOTES.md:L2252`).
- Live-check scripts are not run by `npm test`; they need the running app and `secrets/` on disk (`NOTES.md:L26`).
- Rename/flip cards must grep builder-return tests, not just app.js pins, and flip pins same-strength with the reason recorded (`NOTES.md:L2203`); flip field accesses with word-boundary regex and grep the diff afterwards (`.message` substring hazard) (`NOTES.md:L2205`); grep the bwrap-skipped suites whenever a reply type/field changes — they are CI-only consumers (`NOTES.md:L2213`).
- Keep individual edit replacements shorter / split big rewrites; `/tmp` redirect targets do not persist across bash calls — write repo-local outputs and inspect/delete in the same call (`NOTES.md:L2196`).
- Long-running htpc gate/test launches over ssh: use a detached named container (`docker run -d --rm --name <slug>-run ...`) and poll `docker logs <slug>-run`; never `setsid`/`nohup` + `&` in the ssh session — the launch dies with the session (B1 gate ffc04f9: setsid launch died, ~5 min lost; detached `pdw-c-gate-b1-run` completed) (`NOTES.md:L253`). Remove the container when done.

## Deploys

- Agents never deploy production; the owner redeploys by hand from `main`, and merging deploys nothing (`NOTES.md:L2301`, `NOTES.md:L2379`, `NOTES.md:L2556`; earlier "deploy only on user go-ahead" at `NOTES.md:L228`/`L312` is superseded by this).
- Under no circumstances reboot/restart/recreate/stop any container in the existing Pi Durable (harness) stack; to test, create new stacks clearly labelled dev (2026-12-06; `NOTES.md:L1316-L1319`).
- Identify the target first: `pi.thevibeden.uk` is prod2 (192.168.1.10), not this host's prod (192.168.1.30:8790) (`NOTES.md:L455`); confirm which compose project actually runs prod with `docker compose ls` before deploying (`NOTES.md:L593`).
- Back up prod app-data before deploying (streaming tar to the git-ignored backup dir; bind mounts fail under SELinux here) (`NOTES.md:L157`).
- Post-deploy: verify healthz/containers/`.deployed-commit`, then read-only checks only on prod (`NOTES.md:L158`).
- Bind defaults are `0.0.0.0` for both app and prod (loopback via env var) (2026-12-05 user m02610, user m03033; `NOTES.md:L661`, `NOTES.md:L734`; replaces `NOTES.md:L588`/`L590`).
- After every dev `docker compose up`, re-attach the portal to the test network or SSH tools fail DNS: `docker network connect pi-ssh-test_lab pi-durable-web-portal-1` (`NOTES.md:L731`, `NOTES.md:L749`).
- Deploy app+runner together from one tree; an old runner ignores the `directory` key (`NOTES.md:L2163`, `NOTES.md:L2135`).
- Tagging/pushing the release tag and the production update remain the owner's; the tag must equal `package.json` (`NOTES.md:L2301`).
- Do not add redeploy-after-merge reminders to current STATE entries (the owner knows) (`NOTES.md:L2294`).
- After an owner redeploy, a reload/manual browser or device QA is still owed where the card needs it (`NOTES.md:L1800`, `NOTES.md:L1902`, `NOTES.md:L2248`).

## Live tests and models

- Live tests: `claude-haiku-5-5` only, context ≤ 100000; paid APIs allowed (2026-11-22 user m01192; `NOTES.md:L5`).
- Model/live calls run on dev only; production gets read-only WS checks, no model call and no chat created (`NOTES.md:L158`, `NOTES.md:L217`). Inspect prod instances read-only only (`NOTES.md:L1879`, `NOTES.md:L1881`).
- Parked tools (`ask_user`, git/github push, `delegate*`) stay `callers:[model]` model-direct only; scripts excluded (`NOTES.md:L1949`).
- Codemode everywhere with no setting (no-tools voice chats excepted), `models:false` adopted (`NOTES.md:L1949`, `NOTES.md:L1951`, `NOTES.md:L2295`).

## Merging

- Once the user approves a multi-step PLAN, finish every step before pausing; pause only for failures unfixable in three attempts, unexpected issues needing the user, or items under STATE "Known / needs user" (user m00159; `docs/agents/WORKFLOW.md` Autonomy).
- Work branch-per-task on `agent/<name>-<task>`; never commit to `main` (2026-11-28 user m01861; `NOTES.md:L435`, `NOTES.md:L620`).
- Never force-push `main` or any branch another agent may use; non-fast-forward is refused on any branch; keep the branch-policy regex in sync in `src/git-policy.ts` and `runner/git-bundle.ts` (`NOTES.md:L436`).
- A pull request must be opened before any change reaches `main`; an agent may merge its own PR once `npm run typecheck && npm test` pass on the PR head, with a merge commit (user m02057, user m02072; `NOTES.md:L852`, `NOTES.md:L634`, `NOTES.md:L441`; `docs/agents/WORKFLOW.md` rules 6 and Unattended mode).
- `github_merge` may merge into `main` (no approval-card option chosen), keeping its gates: pinned 40-hex caller SHA = head SHA, `mergeable_state=clean`, forks refused, head must be an `agent/<name>-<task>` branch, merge commit only (2026-12-05 user m02874, user m02877; `NOTES.md:L688`; replaces `NOTES.md:L666`).
- A push to `main` always gets an approval card, even with per-chat Allow-always on, and the grant is saved only after the decision is delivered (2026-12-05 user m02675; `NOTES.md:L638`).
- Merge only at a pinned head/SHA with CI `test`+`compose-config` green at that head; re-poll CI if the head moved (`NOTES.md:L2159`, `NOTES.md:L2213`, `NOTES.md:L2243`).
- Confirm the merge commit is an ancestor of `origin/main` after merging (`NOTES.md:L2213`, `NOTES.md:L2236`), and tick PLAN only after the merge lands (`NOTES.md:L2088`).
- On `mergeable_state` unknown/unstable/dirty: wait and re-poll; if `main` moved, merge/rebase `main`, re-run targeted/CI before merging (`NOTES.md:L1889`, `NOTES.md:L1924`).
- Poll CI with `github_read commits/<sha>/check-runs`, not node fetch in bash: bash network exists only with the folder internet switch on, and sandboxed Node fetch needs `NODE_USE_ENV_PROXY=1` to honour the proxy vars (interim: prefix it until the runner redeploy) (PLAN BASH-FETCH).
- Do not rebase/rewrite another agent's branch; merge `origin/main` into it and push fast-forward, no force-push (`NOTES.md:L600`).

## Delegates

- Record-first: the lead's first tool call after a delegate returns (foreground, background steer, or `delegate_wait`) appends verdict + reviewer findings (severity/file:line) to `docs/agents/NOTES.md` before any other step; this lives in tracked `docs/agents/WORKFLOW.md`, not gitignored `AGENTS.md` (`NOTES.md:L2308-L2310`; PLAN L1092).
- Delegate roles `maxTurns 50` (replaces 25; supersedes the maxTurns-25 parts of user m00159) (`NOTES.md:L1892`; merged PR #370).
- An independent reviewer on the full branch diff is required before merging; reviewer gate before commits that change a contract or are large (`NOTES.md:L2174`, `NOTES.md:L2189`, `NOTES.md:L2535`, `NOTES.md:L1777`).
- The orchestrator owns all git state, shared docs (`PLAN.md`/`STATE.md`/`NOTES.md`) and commits; subagents never commit (`NOTES.md:L1946`). No code edits until the lead adopts delegate/planner cards (`NOTES.md:L2168`).
- Start narrow: pre-scope diff paths in briefs for large branches, split reviewers, retry once with a smaller/path-scoped brief on `turn_limit`; cap researcher reports (~1500 words when tables expected) (`NOTES.md:L2246`, `NOTES.md:L2276`, `NOTES.md:L2536`, `NOTES.md:L2235`).
- On implementer timeout the lead verifies the left-behind diff segment-by-segment and finishes gaps; after repeated implementer timeouts (3/3) that series went lead-direct with the same card discipline, reviewer still required (`NOTES.md:L1768`, `NOTES.md:L2189`).
- Log bare-DONE / closing-only delegate answers and re-derive findings directly in parallel (`NOTES.md:L1758`); treat garbled `delegate_wait` results as loud failures in STATE (`NOTES.md:L2386`, `NOTES.md:L2469`).
- Dogfooding: the chat agent runs on this harness, so "you"/"your harness" in a user message means that agent, not this app (`NOTES.md:L671`).

## Unclear — ask the owner

- Whether the sonnet-reviewer-only live exception (`NOTES.md:L22`) still overrides Haiku-only: `scripts/live-chat-review.mjs` uses `claude-sonnet-5-5` and must not be re-run unmodified (`NOTES.md:L311`).
- Whether any numeric live-test spend cap applies: lines 1–900 state none (only model + 100k context); practice was a few short calls with cost noted.
- Whether the htpc fresh-clone full-suite gate is still required before merge (last explicit `NOTES.md:L1870-L1892`) and whether the `/proc/self/exe` symlink typecheck workaround (`NOTES.md:L2297`) still stands — later entries revert to panic/CI.
- Askpass bash pushes vs the app `git_push` tool / folder Allow-always as the current unattended push route (`NOTES.md:L2156`, `NOTES.md:L2270`); the temp root-`.git` copy workaround for nested-clone pushes is recorded as retiring after redeploy, replaced by `github_push directory=` (`NOTES.md:L1800`, `NOTES.md:L2163`).
- `live-*.mjs` scripts defaulting to prod 8787: recorded as a hazard/finding, not an explicit ban (`NOTES.md:L2321`).
- "Delegate fleet out of scope" appears only as billion-context Stage C scoping, not a general ban on delegates (`NOTES.md:L710`).
- Whether the B6 legacy-retirement flag must still stay OFF until the user deploys B6+ and sets it post-soak (`NOTES.md:L2052`) — the no-soak wording at `NOTES.md:L2295` may have superseded the soak condition.
- The exact current container skip baseline (counts drift 31–36 across entries, `NOTES.md:L1810`/`L1923`/`L2452`).
- The 2026-12-09 note that a local prod was deleted from htpc and prod is remote + owner-managed (`NOTES.md:L1514`) reads as host-specific history against the current host stacks — confirm which hosts it binds.
- Whether a paused-for-report merge (`NOTES.md:L2155-L2159`) is a standing rule or was a one-off (that PR later resumed and merged, `NOTES.md:L2167`).
