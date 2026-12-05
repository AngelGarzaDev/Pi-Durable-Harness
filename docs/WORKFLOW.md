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

## Why
A second agent pushed `d74b4d0` to `main` while `agent_a` had unpushed work. The non-fast-forward rejection cost a rebase. Branches keep each agent's unfinished work from landing on `main` by accident.

## Open
- Pull requests: the github_open tool is not required. PRs are opened and merged through the GitHub API with the push token. Used for PRs #1-#3, #12 and #13 (docs/NOTES.md). The owner merged its own PRs without a separate approval, so the ruleset allows this.
- Origin of `d74b4d0`: closed. The user decided the author does not matter. The commit is on `main` as a direct push, before the PR history. No action needed.
- Branch names: this checkout uses `agent/a-portal-mcp` (rule 2 pattern is `agent/<agent>-<task>`; the agent name here is `a`).

## Unattended mode (user, 2026-12-05)
- Agents open their own PRs and merge them into main once `npm run typecheck && npm test` passes. Use github_open for the PR; merge with a merge commit.
- Unattended agents may merge their own PRs (user, 2026-12-05): after typecheck and test pass on the branch, merge with a merge commit, then record the PR number and merge SHA in docs/NOTES.md. Do not force-push.
- If github_open returns 403, or the protect-main ruleset refuses the merge, do not work around it. Record the blocker in docs/NOTES.md and docs/STATE.md, and stop that step.

## Dogfooding and merging (user, 2026-12-05)
- The agent you chat with runs on the same Pi Durable harness this repo develops. "You"/"your harness" in a chat means that agent, not the app being built. Talk about the app in the third person. (Also in AGENTS.md.)
- Merging: `github_merge` (src/github-merge.ts) merges an open, non-draft PR whose base is main and head is agent/<name>-<task>, with a merge commit pinned to the checked head SHA. Same grant as github_open. Use it only after typecheck and test pass on the branch. No squash, no rebase, no force.
