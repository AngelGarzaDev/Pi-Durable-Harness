# Workflow for several agents on one repo

Agents: `agent_a` (this checkout, /var/home/angel/Pi/durable-web, decided by the user 2026-11-28).
Other agents must name themselves in commits and PLAN claims (see below).

## Autonomy (user m00159)
Once the user approves a multi-step PLAN, finish every step before pausing. Pause only for failures you cannot fix in three attempts, unexpected issues that need the user, or items under STATE.md "Needs you". Report at the end or when pausing.

## Rules
1. One working tree per agent. Do not share a checkout.
2. Work on a branch `agent/<agent>-<task>` (for example `agent/a-steer-test`). Never commit directly to `main`.
3. Before starting, claim the PLAN item: change `[ ]` to `[~] <agent> <branch>` in docs/PLAN.md and push that commit.
4. Keep commits small. Rebase on `origin/main` before pushing (`git fetch && git rebase origin/main`).
5. Before merging: `npm run typecheck && npm test` must pass on the rebased branch.
6. `main` is protected by the GitHub ruleset `protect-main` (active since 2026-11-28): direct pushes, force-pushes and deletions are refused, and changes need a pull request. Do not try to push to `main`. Steps: (a) rebase on `origin/main`, run `npm run typecheck && npm test`; (b) push `agent/<agent>-<task>`; (c) once the tests pass, open a pull request from that branch into `main` without asking first (user m02057); (d) the agent that opened the PR merges it itself once the tests pass (user m02072). Merge with a merge commit, not a force push. Never open or merge a PR for untested work.
7. Never force-push `main` or any branch another agent may use. If a push is rejected, fetch, rebase, retest. Do not overwrite.
8. Deploys (dev and prod) run from `main` only.
9. Each agent records its pushes in docs/NOTES.md with the agent name.

## Credentials (user, 2026-12-05)
- Never use a credential prompt (GUI askpass window, Username prompt). Every git network command runs with the one-off askpass script and `GIT_TERMINAL_PROMPT=0` (see docs/NOTES.md, RULE 2026-12-05). A prompt can halt the run when the user is away.

## Why
A second agent pushed `d74b4d0` to `main` while `agent_a` had unpushed work. The non-fast-forward rejection cost a rebase. Branches keep each agent's unfinished work from landing on `main` by accident.

## Open
- Pull requests: the github_open tool is not required. PRs are opened and merged through the GitHub API with the push token. Used for PRs #1-#3, #12 and #13 (docs/NOTES.md). The owner merged its own PRs without a separate approval, so the ruleset allows this.
- Origin of `d74b4d0`: closed. The user decided the author does not matter. The commit is on `main` as a direct push, before the PR history. No action needed.
- Branch names: this checkout uses `agent/a-portal-mcp` (rule 2 pattern is `agent/<agent>-<task>`; the agent name here is `a`).

## Unattended mode (user, 2026-12-05)
- Agents open their own PRs and merge them into main once `npm run typecheck && npm test` passes. Use github_open for the PR; merge with a merge commit.
- github_merge may merge into main (owner decision 31 revised, user m02877, 2026-12-05): gates are the pinned head sha, a clean mergeable state, and no forks. No approval card is asked for merges (accepted risk, user decision).
- Unattended agents may merge their own PRs (user, 2026-12-05): after typecheck and test pass on the branch, merge with a merge commit, then record the PR number and merge SHA in docs/NOTES.md. Do not force-push.
- If github_open returns 403, or the protect-main ruleset refuses the merge, do not work around it. Record the blocker in docs/NOTES.md and docs/STATE.md, and stop that step.

## Rule update (user, 2026-12-05): PR before any merge to main
- A pull request must be opened before any change reaches `main`. No direct pushes to `main`.
- An agent may merge its own PR once `npm run typecheck && npm test` passes on the PR head (merge commit, no force-push).
- Record the PR number and merge SHA in docs/NOTES.md.

## Rule update (user, 2026-12-05): agent_b merges to main after tests pass
- agent_b: once `npm run typecheck && npm test` passes on the branch, open a PR into `main` and merge it yourself (merge commit, pinned head sha). No separate approval is needed.
- Record the PR number and merge SHA in docs/NOTES.md. Do not force-push. If the merge is refused, record the blocker in docs/NOTES.md and docs/STATE.md and stop.

## Rule update (user, 2026-12-10): long-lived feature branch for Agent VCS
- `feat/agent-vcs` is a long-lived integration branch (agent_a) for the Agent VCS work (docs/AGENT-VCS.md). It is the one exception to "task branch -> PR -> main": avc task branches (`agent/a-avc-<task>`) merge into `feat/agent-vcs` only, locally, after `npm run typecheck && npm test` (main suite) plus the subpackage's own tests pass on the task branch. No PR is opened against `main` for this work until a phase gate passes (PLAN Agent VCS item); app-integration code additionally waits for T3.8 sign-off.
- Small app fixes keep landing on `main` as before (all agents). agent_a merges `origin/main` INTO `feat/agent-vcs` periodically (merge commit, retest, resolve keeping both agents' entries) so the branch does not diverge; never rebase/force-push `feat/agent-vcs` once pushed, and never merge `feat/agent-vcs` into `main` before its phase gate.
- Additive-only until Phase 3 integration tasks: Agent VCS code lives in the self-contained `agent-vcs/` subpackage; existing app/runner files are not edited by avc tasks until their card explicitly says to.
- `docs/PLAN.md`, `docs/NOTES.md` and `docs/STATE.md` exist on every branch: `feat/agent-vcs` carries its own copies which evolve with the work, `main`'s copies evolve with small fixes, and the periodic main->feat merges reconcile them. On conflict keep both agents' entries (the established rule).

## Rule update (user, 2026-12-10): agent access to the htpc host for Agent VCS ZFS
- Agents running inside the Pi Durable Web app (e.g. agent_d) reach htpc only via the portal — GUI-configured SSH host with pinned host key — as `piagent@192.168.1.30`; host-side agents use the same piagent rights locally. piagent holds full ZFS delegation on pool `faststore` and POSIX ACLs on `/mnt/faststore` and `/mnt/faststore/avc` (docs/AGENT-VCS.md amendment 6; docs/PLAN.md P0b addendum; docs/NOTES.md 2026-12-10). All Agent VCS ZFS work happens through that access on /mnt/faststore. Delegated mount still refuses for non-root, so avcd runs as a root systemd service (plan decision). This grants nothing on TrueNAS production or either production-shaped app stack — never touch those.
