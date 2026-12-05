# STATE (2026-12-05)

agent_b: About dialog (branch agent/b-about-dialog). Attributions moved out of the page into an About dialog in the top bar. The old sidebar credit line is removed.

## Current task
Done: About dialog merged to main as PR #61 (merge d652b90). PR #60 superseded; its branch agent/b-about-dialog remains on origin.

## How to run
- npm run typecheck && npm test
- Dev deploy: docker compose up -d --build; curl -s http://127.0.0.1:8787/healthz returns ok. Not possible from the agent container (no docker).

## Known / open
- About dialog not checked in a real browser or deployed.

## Needs you
- Deploy the app from main to check the About button.
