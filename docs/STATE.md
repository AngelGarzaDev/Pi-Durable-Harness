# STATE (2026-12-05)

agent_b: About dialog (branch agent/b-about-dialog). Attributions moved out of the page into an About dialog in the top bar. The old sidebar credit line is removed.

## Current task
PR into main, then merge once typecheck and tests pass on the PR head (rule in docs/WORKFLOW.md: agent_b merges its own PR).
Rebased onto origin/main (0053a9b). Conflicts resolved: index.html keeps the About dialog and drops agent_a's sidebar credit; NOTES kept both blocks.

## How to run
- npm run typecheck && npm test
- Dev deploy: docker compose up -d --build; curl -s http://127.0.0.1:8787/healthz returns ok. Not possible from the agent container (no docker).

## Known / open
- PR #60 was refused once with mergeable_state dirty (main had moved). After rebase, re-check before merging.
- About dialog not checked in a real browser or deployed.

## Needs you
- Deploy the app from main to check the About button.

## agent_b: workspace location (PR #67)
New chats autofill AGENTS.md with the workspace location when missing; the location is always in model instructions. Tests in chat-folder and folder-rules. Merged via PR #67 after rebase onto main.
