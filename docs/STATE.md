# STATE

## Current (agent_b, branch agent/b-pi-upgrade-19)
- Task: upgrade Pi packages 1.6.0 -> 1.9.0 so Muse Ember 1.1 (`muse-ember-1.1`, Meta, 2026-12-08) appears in the picker. pi-ai/pi-durable/chord/pi-mcp are version-locked; all four are now 1.9.0 (package.json + lock, committed d6811d7, pushed).
- TrueNAS typecheck (node:24, fresh clone ~/Pi-Durable-Web-Dev-Upgrade) found the 1.6->1.9 breaking changes: tagged tool parks / onYield results, submit(tx,…) -> admit(tx,…), tagged SignalState, required FileSystem.flushDir. All fixed in working tree, NOT yet committed: src/ask.ts, src/push-approval.ts, src/review.ts, src/keep-going-hook.ts, src/tools/remote-env.ts, runner/server.ts (flushDir forwarded through /v1/call).
- Branch was renamed 1.9 -> 19 (dots fail the agent-branch push regex).

## Next step
1. Commit the 6 fix files + this STATE/NOTES update on agent/b-pi-upgrade-19, push via git_push.
2. On TrueNAS in ~/Pi-Durable-Web-Dev-Upgrade: git pull, re-run node:24 `npm ci && npm run typecheck && npm test`. Fix anything that surfaces.
3. Open PR (only when tests pass on TrueNAS), merge with merge commit, then deploy a FRESH dev stack from main: project pi-durable-web-dev-upgrade, port 18788, checkout ~/Pi-Durable-Web-Dev-Upgrade. Verify healthz, model list includes muse-ember-1.1, login, live Ember chat if a Meta key is present. Never touch harness (pi-durable-web-*-1), prod, llama_cpp, or the dev-verify stack.

## How to run / test
- Local: `npm run typecheck && npm test` — typecheck CANNOT run in this chat container (typescript-go panics, no /proc); npm itself works via proxy. Use TrueNAS for typecheck/full tests.
- TrueNAS: SSH tool, host `truenas`, piagent sudo docker. Upgrade checkout: ~/Pi-Durable-Web-Dev-Upgrade. Dev-verify checkout ~/Pi-Durable-Web-Dev-Verify-fresh is on branch agent/b-android-mcp — do not switch it. Test pattern: `sudo docker run --rm -v "$PWD:/work" -w /work node:24 bash -lc 'npm ci --no-audit --no-fund && npm run typecheck'` (npm ci prints notices only on success).

## Known / needs user
- Live Ember 1.1 call needs a Meta API key on the dev stack (Settings -> Provider keys, or stored key). Without it, verify the model appears in the picker and a call fails only on auth, not "Unknown model".
- .tmp-android-wt/ is untracked in this checkout - never commit it.
