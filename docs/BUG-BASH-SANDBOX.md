# Bug report: bash unavailable with Orchestrator off in the project folder

Date: 2026-12-05
Reported by: agent_b (in the pi-durable-web chat, folder `durable-web`)

## Summary
With Orchestrator off, every bash call in the project folder is refused,
even for plain commands run inside that folder (e.g. `git status`, `npm test`).

## Steps to reproduce
1. Open a chat scoped to `/workspace/durable-web` with Orchestrator off.
2. Run any bash command, e.g. `cd /workspace/durable-web && git status -sb`.
3. The tool returns an error and the command never runs.

## Actual result
```
bash is unavailable in this folder: the sandbox (bwrap) is not available in the runner.
Turn on Orchestrator for this folder, or ask the operator to enable the sandbox.
```

## Expected result
Bash should still run inside the project folder with Orchestrator off.
Orchestrator off should confine bash to the project folder, not disable it.
Only operations that need Orchestrator (outside the folder) should be refused.

## Impact
- Cannot run `npm run typecheck && npm test` in the confined chat.
- Cannot run git (status/commit/push) there; work on `agent/b-folder-delete`
  (folder deletion: code + tests + docs) stayed uncommitted and unverified.
- The user confirmed this is a bug and will grant Orchestrator access as a
  workaround while it is fixed.

## Notes
- Earlier the same refusal blocked the whole folder-delete task; remote_exec
  on truenas was not a workaround (no repo/docker there).
- No files outside `/workspace/durable-web` were touched while reporting this.
