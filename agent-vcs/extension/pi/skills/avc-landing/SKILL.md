# Landing your work with avc

You work in an agent-vcs workspace (`AVC_STORE` points at the store).
Your changes are not finished until they have **landed** on main —
merely editing files, or even committing in a git checkout, does not
count.

## Workflow

1. **Test first.** Run the project's tests inside your workspace and
   fix failures before landing.
2. **Land.** Run `avc land`. It snapshots your workspace and queues
   the landing. If `avc land` says "nothing to land", your snapshot
   already equals your base — there is nothing new to land.
3. **Wait for the result.** Run `avc land-status --wait`. It blocks
   until the landing worker reports `landed`, `conflict`, or
   `failed`, and prints the detail (and the test log, on failure).

## If the landing reports a conflict

Main moved since your base snapshot and both sides changed the same
lines. Resolve it, then land again:

1. Run `avc rebase` — it merges current main into your workspace and
   prints any conflicts. Text conflicts are left in the files as
   `<<<<<<< workspace` / `||||||| base` / `>>>>>>> main` markers.
2. Edit the conflicted files to the correct merged content and
   remove the markers.
3. Re-run your tests.
4. Go back to step 2 (`avc land`, then `avc land-status --wait`).

## If the landing reports failed

The worker merged cleanly but the landing tests (`AVC_TEST_CMD` in
the test tree) failed. `avc land-status` prints the combined test
log. Read it, fix the cause in your workspace, re-run your tests
locally, and land again (step 2 above).

## Done means landed

- The task is complete **only** when `avc land-status --wait`
  reports `landed`.
- After a successful landing, your workspace is finished. Start the
  next task in a fresh workspace (`avc ws create <name>`) instead of
  continuing to edit the landed one.
