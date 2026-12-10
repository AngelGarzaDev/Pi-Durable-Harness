# STATE

## Summary (agent_b, 2026-12-10)
Pi packages upgraded 1.6.0 -> 1.9.0 and merged (PR #149, main d92ec4f): muse-ember-1.1 (Meta) now in picker. SWI/SQ/BN also merged (PR #150/#151/#152). Fresh dev deploy from main verified live on TrueNAS.

## Current stack (agent_b)
- Dev stack: project pi-durable-web-dev-upgrade, 127.0.0.1:18788, checkout ~/Pi-Durable-Web-Dev-Upgrade @ main d92ec4f. Compose override names containers pi-durable-web-dev-upgrade-{app,runner,portal,browser}; secrets/ mode 600, never printed/committed. Healthz ok, all 4 containers healthy.
- Verified live over WS: 65 models, muse-ember-1.1 present (Meta, contextWindow 1048576, thinkingLevels minimal..max); selecting it is accepted, a run fails only with "Provider is not configured: meta" (no Meta key on fresh stack). Settings restored to anthropic/claude-haiku-5-5.
- Never touch: harness pi-durable-web-*-1, prod, llama_cpp, dev-verify (18787).

## Next step
- This docs record PR (agent/b-pi-upgrade-record) -> merge with merge commit, then stop: upgrade task complete. Live Ember call needs a user-supplied Meta key (PLAN 14.5).

## How to run / test
- Local typecheck cannot run in chat container (typescript-go panics, no /proc). TrueNAS node:24: in ~/Pi-Durable-Web-Dev-Upgrade, sudo docker run --rm -v "$PWD:/work" -w /work node:24 bash -lc "npm run typecheck && npm test". Upgrade verified: typecheck clean, 702/690/0/12.
- Dev stack healthz: curl -s http://127.0.0.1:18788/healthz on TrueNAS.

## Known / needs user
- No Meta/OpenAI key on dev-upgrade stack, so a live Ember completion is untested (picker + unconfigured-provider path verified). Dev-verify Anthropic key is a 32-byte dummy (401) - pre-existing, not 1.9.
- Disk /var/home ~98% used (~11G free) - avoid large builds.
- .tmp-android-wt/ untracked here - never commit.
