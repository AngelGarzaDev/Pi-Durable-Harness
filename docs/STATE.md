# STATE

## Summary (agent_b, 2026-12-10)
Pi packages upgraded 1.6.0 -> 1.9.0 and merged (PR #149, main d92ec4f): muse-ember-1.1 (Meta) now in picker. SWI/SQ/BN also merged (PR #150/#151/#152). Fresh dev deploy from main verified live on TrueNAS. Additionally, the user-reported keep-going bug is fixed on branch agent/b-keep-going-review (PLAN 11.8, PR #154 merging): in chats with answer review on, the review hook (installed first, onYield first-result-wins) silently prevented keep-going from ever running; the review task now applies the precomputed keep-going decision when the answer stands. Full suite 726/726 + typecheck clean on this host.

## Current stack (agent_b)
- Dev stack: project pi-durable-web-dev-upgrade, 127.0.0.1:18788, checkout ~/Pi-Durable-Web-Dev-Upgrade @ main d92ec4f. Compose override names containers pi-durable-web-dev-upgrade-{app,runner,portal,browser}; secrets/ mode 600, never printed/committed. Healthz ok, all 4 containers healthy.
- Verified live over WS: 65 models, muse-ember-1.1 present (Meta, contextWindow 1048576, thinkingLevels minimal..max); selecting it is accepted, a run fails only with "Provider is not configured: meta" (no Meta key on fresh stack). Settings restored to anthropic/claude-haiku-5-5.
- Never touch: harness pi-durable-web-*-1, prod, llama_cpp, dev-verify (18787).
- The htpc harness stack image is still the 2026-12-05 build (pre-PR148/pre-1.9, keep-going default OFF); redeploy from main to pick up current defaults and the 11.8 fix.

## Next step
- Merge PR #154 (11.8), report root cause to the user, then stop. Live Ember call needs a user-supplied Meta key (PLAN 14.5). Next htpc dev deploy should also visually re-check SWI's sidebar dot with a parked run. Older PLAN items remain user-blocked (5.2, 12.6/S4, SA4 D1-D6, 14.5).

## How to run / test
- On this htpc checkout: npm run typecheck && npm test (726 tests) works directly.
- TrueNAS: in ~/Pi-Durable-Web-Dev-Upgrade, sudo docker run --rm -v "$PWD:/work" -w /work node:24 bash -lc "npm run typecheck && npm test". Dev stack healthz: curl -s http://127.0.0.1:18788/healthz on TrueNAS.

## Known / needs user
- No Meta/OpenAI key on dev-upgrade stack, so a live Ember completion is untested (picker + unconfigured-provider path verified). Dev-verify Anthropic key is a 32-byte dummy (401) - pre-existing, not 1.9.
- Disk /var/home ~98% used (~11G free) - avoid large builds.
- .tmp-android-wt/ untracked here - never commit.
- Harness lesson (bit repeatedly): parallel tool calls in one block silently drop/roll back executions (writes, edits, bash results). Run tools sequentially and verify edits with grep.
