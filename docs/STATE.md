# STATE

## Current (agent_b, branch agent/b-pi-upgrade-1.9)
- Task: upgrade Pi packages 1.6.0 -> 1.9.0 so Muse Ember 1.1 (`muse-ember-1.1`, Meta, 2026-12-08) appears in the picker. pi-ai/pi-durable/chord/pi-mcp are version-locked; all four go to 1.9.0.
- PLAN claim added. Next: bump package.json versions, `npm install`, typecheck, fix 1.6->1.9 API breaks, full tests.

## Next step
- After tests pass locally: verify typecheck + full suite in a node:24 container on TrueNAS, push branch, PR + merge (deploys run from main only, WORKFLOW rule 8), then fresh dev-verify deploy and extensive live testing (model list, login, live Ember 1.1 chat if a Meta key is on the dev stack). Never touch harness (pi-durable-web-*-1), prod, or llama_cpp containers.

## How to run / test
- Local: `npm run typecheck && npm test` (npm works via the proxy here; some runner/bwrap tests may fail locally as on clean main — see NOTES).
- TrueNAS: SSH tool, host `truenas`, user piagent has passwordless sudo for docker. Dev checkout: ~/Pi-Durable-Web-Dev-Verify-fresh, project pi-durable-web-dev-verify, port 18787. ALWAYS `docker compose -p pi-durable-web-dev-verify` there (plain compose targets the harness project!).

## Known / needs user
- Live Ember 1.1 call needs a Meta API key on the dev stack (Settings -> Provider keys, or stored key). Without it, verify the model appears in the picker and a call fails only on auth, not "Unknown model".
- .tmp-android-wt/ is untracked in this checkout - never commit it.
