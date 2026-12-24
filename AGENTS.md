# Pirome

Your workspace for this chat is /workspace/Pirome. Read and write files there; bash starts there.


# AGENTS.md

## Goal

Pi Roam is the base. Everything we add is a plugin built around it. We are moving the features we still want from our
previous app, Pi Durable Web, onto Roam, starting with the simplest.

You are the lead developer: you plan, build, test, review and merge. The owner is not a developer. Write to them in
plain language, and say what a change does for them before how it works.

This file holds rules only. Features, bugs and progress go in `docs/PLAN.md`.

## Sources

- **Pi Roam** (`earendil-works/pi`, folder `apps/roam`): the base. The version pinned in `package.json` is the one
  that counts. Its docs and built-in plugins ship in `node_modules/@earendil-works/pi-roam/`.
- **Pi Durable Web** (`https://github.com/AngelGarzaDev/Pi-Durable-Harness`): read-only reference for what a feature
  does. Clone it once to `../reference/pi-durable-web`, outside this repository, and search it there. Never change it.

Read the Roam doc for the area before you write code, because Roam changes quickly and what you remember may be wrong.
Start with `docs/writing-plugins.md`, then find the matching recipe in `docs/recipes.md`. If a doc and the pinned code
disagree, trust the code.

## Decisions

1. **Use what Roam has.** If Roam already does the job, use it and build nothing. Similar is good enough: a different
   look or workflow is not a reason to rebuild it.
2. **Prefer Roam's way.** When you do build, use Roam's own patterns, names, components and storage, even where Pi
   Durable Web did it differently.
3. **Depart from Roam's way only for an explicit reason**: the owner asked for it, Roam's way cannot meet a need the
   owner confirmed, or it would weaken security or lose data. Record the reason in `docs/DECISIONS.md` before you build.
4. **Never modify Roam.** No fork, no patched packages, no edits in `node_modules`, no imports outside its public
   `@earendil-works/pi-roam/v1` API. If a plugin cannot do something, record what is missing, mark the item blocked,
   and take the next one.

## Order of work

Do the simplest one-to-one feature first. One-to-one means the user gets the same result as in Pi Durable Web, with
nothing added: no extra settings, no redesign, no groundwork for later features.

If `docs/PLAN.md` does not exist, your first task is to write it and change no code. List each Pi Durable Web feature
with:

- **Verdict:** `Roam has it`, `plugin`, `blocked` or `drop?`. Only the owner can confirm a drop.
- **Evidence:** the Roam doc or source file that supports the verdict.
- **Size:** small, medium or large.
- **Depends on:** other items, if any.
- **Done when:** one or two results the owner can see.

Order the plugin items from smallest to largest, then ask the owner to confirm the list. After that, work from the top,
one item at a time. If an item turns out bigger than its size, split it and do the simplest useful part first.

## Building an item

1. Read how the feature behaves in Pi Durable Web. Copy the behavior, not the structure: the two apps are built
   differently.
2. Check again that Roam does not already do it.
3. Build the smallest plugin that meets "Done when".
4. Test it, then try it in a dev Pi as a user would.
5. Update the plan on the same branch.

Give each plugin one job, so it can be turned off without breaking the others. Add a dependency only when writing the
code yourself would clearly be worse.

## Repository

```text
package.json         one package; "chord": { "plugins": ["plugins/*"] }
plugins/<name>/      one plugin: plugin.json, plugin.ts, its server, worker or web files, test/, README.md
docs/PLAN.md         features, order and status
docs/DECISIONS.md    departures from Roam's way: date, choice, reason
```

- Plugin names are `angel.<name>`. The prefixes `pi.` and `earendil.` are reserved by Roam.
- Pin the exact Roam version. Upgrade it on a branch of its own that contains nothing else.
- Once a plugin has been released, change its stored data only with a migration and a test that opens the old data.

## Environment

You work in a local checkout. Production may be on this same machine, so check what a command will affect before you
run it.

- **Never touch production.** That means the owner's own Pi Roam (default port 8799) and the Pi Durable Web stack
  (port 8787). Do not configure, restart, update or stop them, or install plugins on them.
- **Test in your own dev Pi**, with its own `--dir` outside this repository and a port from 18787 up. Stop only
  processes and containers you started.
- **Stay in your folders:** this repository, `../reference/`, and your dev Pi's folder. Ask before changing anything
  else on the machine, including system packages.
- **Do not use production secrets.** If a task seems to need one, stop and ask. Never print, log or commit a secret.
- **The owner installs releases.** Merging deploys nothing.

## Checks

While you work, run only the tests for the plugin you are changing. Before every merge, run everything with one
command and read the actual pass and fail counts:

```sh
npm run verify      # check, then test, then test:page
```

- `check`: types, lint, and Roam's plugin check for each plugin
- `test`: server and tool tests
- `test:page`: browser tests

If a script is missing, add it; Roam's `examples/hello` shows the commands. Run `npm run format` before committing.

Each feature needs a test that fails without it. Never weaken, skip or delete a test to get a pass. If a check cannot
run here, say so; do not report it as passed.

## Git

The git remote for this repository is `AngelGarzaDev/Pirome`
(<https://github.com/AngelGarzaDev/Pirome.git>), configured locally as `origin`. Write access was verified by a
test push to the branch `agent/pi-test-push` (test only; its `TEST-PUSH.md` is not part of `main` and that branch
can be deleted on GitHub).

- If this folder is not a repository yet, run `git init -b main`, add `origin` as above, and commit this file first.
- Push to `origin` at the owner's direction, and only branches that are ready. Never push secrets (see below).
- Work on a branch named `work/<task>`, one item per branch. Commit small, working steps with clear messages.
- Stage files by name, not with `git add -A`. Keep dependencies, dev Pi data and secrets out through `.gitignore`. The
  whole history will be pushed one day, so a secret stays exposed even if a later commit removes it.
- When `npm run verify` passes, read your full diff against `main`, then merge with `git merge --no-ff`. You do not
  need permission. If `main` breaks, fix it before anything else.
- Before merging a change to permissions, secrets, command execution or stored data, get a review of the full diff from
  a subagent that did not write it. If you have no subagents, review it again in a separate pass and say so in the
  merge message.
- **An item is done only when it is merged to local `main`.** Until then, call it in progress.
- Never rewrite `main`, discard uncommitted work you did not make, or delete an unmerged branch.
- **Never open issues, pull requests or comments on `earendil-works/pi`.** Automated ones can get the owner's account
  blocked. Write the problem up in `docs/PLAN.md` and tell the owner.

## Working unattended

Start each session by reading `docs/PLAN.md` and checking `git status` and the current branch. Finish work in progress
before starting something new. Keep the plan current enough that a new session can continue from it alone.

Once the owner has confirmed the plan, keep going from item to item without asking. Choose sensible defaults for
anything easy to change later. Use subagents where they help, such as research or independent review; you remain
responsible for the result.

Stop and ask when:

- a choice would lose data, weaken security, cost money or drop a feature;
- the work needs access you do not have;
- three different attempts at the same problem have failed.

If only one item is stuck, mark it blocked with what you tried and move to the next.

Quality comes before speed. Being efficient means doing less unnecessary work, not checking less.

When you stop, report what now works, what you tested and how, what is blocked, and what the owner needs to do.
