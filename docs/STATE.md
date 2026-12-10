# STATE

## Current (agent_b, branch agent/b-pi-upgrade-19)
- Task: upgrade Pi packages 1.6.0 -> 1.9.0 so Muse Ember 1.1 (`muse-ember-1.1`, Meta, 2026-12-08) appears in the picker. DONE code+tests: all four Pi deps 1.9.0, 1.6->1.9 breaking changes fixed (tagged parks/onYield/SignalState, submit->admit, flushDir through runner), thinking test moved to catalog-present models. TrueNAS node:24 (~/Pi-Durable-Web-Dev-Upgrade, head 42add0c): typecheck clean, npm test 702 tests / 690 pass / 0 fail / 12 skipped. origin/main still e3208d5 (no rebase needed).

## Next step
1. Commit this docs update, push, open PR from agent/b-pi-upgrade-19 into main, merge with a merge commit (tests green, WORKFLOW rule: agent merges its own PR).
2. On TrueNAS ~/Pi-Durable-Web-Dev-Upgrade: checkout main, deploy a FRESH dev stack from main: `docker compose -p pi-durable-web-dev-upgrade up -d --build` with APP_BIND=127.0.0.1 + APP_PORT=18788 (check compose env names first), secrets via scripts/setup-secrets.sh pattern used for dev-verify (mode 600, never printed). Then: healthz ok, model list includes muse-ember-1.1, login with the stack's app token, send a chat on Ember 1.1 if a Meta key is available (stored key or Settings -> Provider keys). Never touch harness (pi-durable-web-*-1), prod, llama_cpp, or dev-verify.

## How to run / test
- Local typecheck cannot run (typescript-go panics, no /proc in this chat container). TrueNAS pattern: `sudo docker run --rm -v "$PWD:/work" -w /work node:24 bash -lc 'npm run typecheck && npm test'` in ~/Pi-Durable-Web-Dev-Upgrade.
- Checkouts on TrueNAS: ~/Pi-Durable-Web-Dev-Upgrade (this branch, then main for deploy); ~/Pi-Durable-Web-Dev-Verify-fresh is on agent/b-android-mcp — do not switch it.

## Known / needs user
- Live Ember 1.1 call needs a Meta API key on the new dev stack. Without it, verify the picker lists muse-ember-1.1 and a call fails only on auth, not "Unknown model".
- .tmp-android-wt/ is untracked in this checkout - never commit it.
