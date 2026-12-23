# Workflow for several agents on one repo

Standing rules: docs/agents/RULES.md — read it before starting.

Agents: each agent works in its own checkout (for example `agent_a` in `/workspace/durable-web-a`; the historical `/var/home/angel/Pi/durable-web` checkout path is superseded by the per-agent checkouts).
Other agents must name themselves in commits and PLAN claims (see below).

## Autonomy (user m00159)
Once the user approves a multi-step PLAN, finish every step before pausing. Pause only for failures you cannot fix in three attempts, unexpected issues that need the user, or items under STATE.md "Known / needs user". Report at the end or when pausing.

## Rules
1. One working tree per agent. Do not share a checkout.
2. Work on a branch `agent/<agent>-<task>` (for example `agent/a-steer-test`). Never commit directly to `main`.
3. Claim visibly before starting work. The shared branch `agent/shared-claims` holds `docs/agents/CLAIMS.md`, one line per active claim: `<card ID> <agent> <branch> <date>`. To claim: fetch `agent/shared-claims`, add your line, commit, and push straight to `agent/shared-claims` (fast-forward only, never force). If the push is refused as not up to date, fetch again, and if someone else now holds the card, pick another. To release: remove your line the same way when your PR merges or you stop. The `[~]` marker in PLAN.md still goes in with your work PR as the record. Pre-claim cross-check (added 2026-12-23 after the ALIGN-FIX race, agent_a PR #620 superseded by agent_b PR #617): CLAIMS.md alone does not prove a card is free — before pushing your claim line, also grep PLAN.md for the card ID/`[~]`, check open PRs and remote branches (`git ls-remote origin 'refs/heads/agent/*'`) for the card, and re-read CLAIMS.md after fetching shared-claims; repeat the same checks immediately before implementing. If another agent holds or has visibly started the card, pick another card instead of racing a duplicate implementation.
   Fallback: when the `github_push` tool is unavailable in a checkout, claim by PR — the claim commit (`[ ]` -> `[~] <agent> <branch>` in docs/agents/PLAN.md) goes in its own small PR, merged before work starts (the pre-WF2 route; see the WF2-1/WF2-2 lock-test record in NOTES.md).
3b. Claim rule: claim only a card whose Depends cards are all merged. Voice cards: the agent that built V0-2 (agent_b) approves any change to the voice protocol (`shared/protocol.ts` voice section) and checks that a wave's Depends are merged before its cards are claimed.
4. Keep commits small. Rebase on `origin/main` before pushing (`git fetch && git rebase origin/main`).
5. Before merging: `npm run typecheck && npm test` must pass on the rebased branch. Recorded exception: in a chat container without `/proc` the pinned typecheck (tsgo) panics locally; there the authoritative verification is a fresh clone in Docker `node:24` (htpc/truenas) — see docs/agents/STATE.md "How to run / test". Local targeted test runs still count as a local gate, never as the authoritative full run.
6. `main` is protected by the GitHub ruleset `protect-main` (active since 2026-11-28): direct pushes, force-pushes and deletions are refused, and changes need a pull request. Do not try to push to `main`. Steps: (a) rebase on `origin/main`, run `npm run typecheck && npm test`; (b) push `agent/<agent>-<task>`; (c) once the tests pass, open a pull request from that branch into `main` without asking first (user m02057); (d) the agent that opened the PR merges it itself once the tests pass (user m02072). Merge with a merge commit, not a force push. Never open or merge a PR for untested work.
7. Never force-push `main` or any branch another agent may use. If a push is rejected, fetch, rebase, retest. Do not overwrite. The one shared branch everyone pushes to is `agent/shared-claims` (rule 3): never force-push it, never make it the head of a pull request, and never merge it into `main`.
8. Deploys (dev and prod) run from `main` only.
9. Each agent records its pushes in docs/agents/NOTES.md with the agent name.
10. Size limits: NOTES.md 150 KB, PLAN.md 60 KB, STATE.md 30 KB. The agent whose closeout PR takes a file over its limit archives it in a separate commit of that PR: first copy any standing rule from the entries being moved into RULES.md (with source), then move the oldest whole entries, in order, to docs/agents/archive/<FILE>-<yyyy-mm><letter>.md until the file is under two thirds of its limit, then run the no-line-lost check (sorted unique lines of old file = new file + archive) and record `wc -c` before and after in NOTES.md. Archive files are read-only.

## Bug reports
One file per bug in `docs/bugs/<kebab-slug>.md`, with the standard header (`Status`, `Reported`, `Severity`, `Area`, `Fixed in`) defined in `docs/bugs/README.md`. The filename is a permanent ID — never rename it when status changes; update the header and append a dated Resolution instead. The dated `docs/BUGS-*.md` collections are legacy summaries. As with the delegate record-first rule below, this tracked section is the source of truth because `AGENTS.md` is gitignored/local; a local `AGENTS.md` may mirror the one-line instruction.

## Credentials (user, 2026-12-05)
- Never use a credential prompt (GUI askpass window, Username prompt). Every git network command runs with the one-off askpass script and `GIT_TERMINAL_PROMPT=0` (see docs/agents/NOTES.md, RULE 2026-12-05). A prompt can halt the run when the user is away.

## Delegate reports: record first (L1092)
`AGENTS.md` is gitignored and local to each machine, so this rule lives here (tracked); a local `AGENTS.md` may mirror it but is never the source of truth.
- When a delegate returns (foreground result, background steer, or `delegate_wait` return), the lead's first tool call appends the outcome to `docs/agents/NOTES.md` before any other step: verdict/outcome, role and one-line goal, and enough substance to reconstruct the result without the report (for a reviewer, each finding with severity + file:line). Do not analyse, reply, or start other work first: a context reset in between loses the report entirely (PLAN L1092; the Arch F PR3 review survived only as an uncommitted fix diff). Recording is part of the return, not a follow-up.

## Why
A second agent pushed `d74b4d0` to `main` while `agent_a` had unpushed work. The non-fast-forward rejection cost a rebase. Branches keep each agent's unfinished work from landing on `main` by accident.

## Open
- Pull requests (historical, superseded by "Unattended mode" below): early PRs (#1-#3, #12, #13) were opened/merged through the GitHub API with the push token without the github_open tool. Current practice: open via `github_open`, merge own PR after tests pass (see below).
- Origin of `d74b4d0`: closed. The user decided the author does not matter. The commit is on `main` as a direct push, before the PR history. No action needed.
- Branch names: this checkout uses `agent/a-portal-mcp` (rule 2 pattern is `agent/<agent>-<task>`; the agent name here is `a`).

## Unattended mode (user, 2026-12-05)
- Agents open their own PRs and merge them into main once `npm run typecheck && npm test` passes. Use github_open for the PR; merge with a merge commit.
- github_merge may merge into main (owner decision 31 revised, user m02877, 2026-12-05): gates are the pinned head sha, a clean mergeable state, and no forks. No approval card is asked for merges (accepted risk, user decision).
- Unattended agents may merge their own PRs (user, 2026-12-05): after typecheck and test pass on the branch, merge with a merge commit, then record the PR number and merge SHA in docs/agents/NOTES.md. Do not force-push.
- If github_open returns 403, or the protect-main ruleset refuses the merge, do not work around it. Record the blocker in docs/agents/NOTES.md and docs/agents/STATE.md, and stop that step.

## Rule update (user, 2026-12-05): PR before any merge to main
- A pull request must be opened before any change reaches `main`. No direct pushes to `main`.
- An agent may merge its own PR once `npm run typecheck && npm test` passes on the PR head (merge commit, no force-push).
- Record the PR number and merge SHA in docs/agents/NOTES.md.

## Rule update (user, 2026-12-05): agent_b merges to main after tests pass
- agent_b: once `npm run typecheck && npm test` passes on the branch, open a PR into `main` and merge it yourself (merge commit, pinned head sha). No separate approval is needed.
- Record the PR number and merge SHA in docs/agents/NOTES.md. Do not force-push. If the merge is refused, record the blocker in docs/agents/NOTES.md and docs/agents/STATE.md and stop.
