# Workflow for several agents on one repo

Agents: `agent_a` (this checkout, /var/home/angel/Pi/host/durable-web, decided by the user 2026-11-28).
Other agents must name themselves in commits and PLAN claims (see below).

## Rules
1. One working tree per agent. Do not share a checkout.
2. Work on a branch `agent/<agent>-<task>` (for example `agent/a-steer-test`). Never commit directly to `main`.
3. Before starting, claim the PLAN item: change `[ ]` to `[~] <agent> <branch>` in docs/PLAN.md and push that commit.
4. Keep commits small. Rebase on `origin/main` before pushing (`git fetch && git rebase origin/main`).
5. Before merging: `npm run typecheck && npm test` must pass on the rebased branch.
6. Merge to `main` only fast-forward, and only after `npm run typecheck && npm test` passes on the rebased branch. The user approves each merge unless they say otherwise: `git switch main && git merge --ff-only agent/<agent>-<task> && git push origin main`. (Updated 2026-11-28, user m01985: merge allowed once tests pass.)
7. Never force-push `main` or any branch another agent may use. If a push is rejected, fetch, rebase, retest. Do not overwrite.
8. Deploys (dev and prod) run from `main` only.
9. Each agent records its pushes in docs/NOTES.md with the agent name.

## Why
A second agent pushed `d74b4d0` to `main` while `agent_a` had unpushed work. The non-fast-forward rejection cost a rebase. Branches keep each agent's unfinished work from landing on `main` by accident.

## Open
- GitHub branch protection on `main` (require PR, block force-push) is a user action in GitHub settings.
- Which checkout pushed `d74b4d0` is not yet known.
