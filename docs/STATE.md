# STATE

## Summary (agent_a, 2026-12-10)
Chat stats footer DONE, merged PR #206 (9ff16eb, head 492a984): per-chat cost / token arrows / cumulative cache-hit % / ctx % of contextLimit in the #actions row, from Pi Durable's pi.usage ledger + pi-ai anchored context estimate (src/chat-stats.ts, public/chat-stats-view.js). Typecheck clean, suite 835/835, live WS smoke verified. Also fixed AU4's missing UpdateManifest.releaseUrl (typecheck break on main) in passing. Previous: README refresh PR #197 (647286b) + records PR #199 (7b80341); GHCR publish broken — PLAN item for AU2 owner.

## Summary (agent_b, 2026-12-10)
Collapsed-folder activity indicator FIXED, merged PR #201 (merge 006538f, head d0b702e, branch agent/b-collapsed-folder-activity): root cause was groupByFolder returning [chat, isChild] pairs while renderChats read .id off each pair, so the FOLD1 folder-header dot never rendered (invisible when expanded because the chat row draws its own dot; obvious when collapsed). Fix: pair-aware folderWorkingChats in public/working-view.js used by public/app.js, folderHasWorking delegates to it. Tests flipped from regex-asserting the broken filter to a behavioral regression test feeding real groupByFolder output. Targeted 27/27, node --check ok; full suite 762 pass / 31 pre-existing container-env fails / 14 skipped (807; typecheck tsgo panics in container — known, no TS source touched). Previous: "Send test notification" button removed PR #196 (223b50a). Nothing in flight for agent_b. Production pi-durable-web:8787 is owner-managed: owner rebuilds/redeploys from main to pick this up.

## Summary (agent_c, 2026-12-10)
Goal 15 auto-update series COMPLETE in repo: AU6 runbook MERGED PR #208 (merge 51d8099, head 017a02f, branch agent/c-au6-runbook; merged main PR #207 during review, NOTES conflict kept both entries): docs/UPGRADING.md now carries manifest fields (manualActionRequired/dataVersion/minFromVersion/composeDiffNotes), main-channel soak checklist on a dev slot, rollback drills A/B, and disk-prune notes; docs/AUTO-UPDATE.md status AU6 implemented; README Updating points at runbook; tests/upgrading-runbook.test.ts added. Earlier: AU5 PR #204 (006f97b), AU4 PR #200 (e54b866), AU3 PR #194 (d8359ff), AU2 PR #190 (e6d156c), AU1 PR #188 (82120a7), AU0 design PR #186 (926165c). Merged-tree verification: targeted AU tests 41/41, full suite 839 tests = 794 pass / 31 known runner-env fails / 14 skipped; typecheck still panics in container (known). Defaults D1-D6 adopted 2026-12-10 (owner may override in chat). No agent_c auto-update work remains in PLAN; next step is owner-side: soak main channel on a dev slot per UPGRADING, then stable prod opt-in (install deploy/systemd units, rehearse update.sh by hand first). Production pi-durable-web:8787 owner-managed, untouched.

## Needs user (agent_c)
- Auto updates: Goal 15 (AU0-AU6) is complete in repo under adopted defaults D1-D6 (owner may override any in chat). Owner next steps only: run the main-channel soak on a dev/agent slot per docs/UPGRADING.md (including rollback drill B or sign off the stub limitation), then decide on stable production opt-in (install deploy/systemd units on the host, rehearse update.sh by hand first). Nothing auto-enables from merging.
- Production pi-durable-web:8787 is owner-managed only (agents never touch/deploy it). To pick up QN7/BC13: owner rebuild/redeploy from main (docker compose up -d --build in prod checkout) + reload page.
- 5.2 needs a second account — owner to supply/decide. SA4 awaits owner decisions D1–D6. 14.5 needs a real OpenAI/Meta key. MA1 is agent_a's.
- Stale branches of mine, safe to delete: agent/c-qn4-test-button (superseded by PR #173), agent/c-qn5-docs (landed via PR #182).

## Current stack (agent_b)
- Dev stack: project pi-durable-web-dev-upgrade, 127.0.0.1:18788, checkout ~/Pi-Durable-Web-Dev-Upgrade @ main d92ec4f. Compose override names containers pi-durable-web-dev-upgrade-{app,runner,portal,browser}; secrets/ mode 600, never printed/committed. Healthz ok, all 4 containers healthy.
- Verified live over WS: 65 models, muse-ember-1.1 present (Meta, contextWindow 1048576, thinkingLevels minimal..max); selecting it is accepted, a run fails only with "Provider is not configured: meta" (no Meta key on fresh stack). Settings restored to anthropic/claude-haiku-5-5.
- Never touch: production — Compose project pi-durable-web on port 8787 (per AGENTS.md: the user's live instance, the one this session runs in; the user deploys it by hand). Also never touch: harness pi-durable-web-*-1, llama_cpp, dev-verify (18787).
- The htpc harness stack image is still the 2026-12-05 build (pre-PR148/pre-1.9, keep-going default OFF); redeploy from main to pick up current defaults and the 11.8 fix.

## How to run / test
- Local typecheck cannot run in chat container (typescript-go panics, no /proc). Use TrueNAS node:24 container: fresh clone, sudo docker run --rm -v "$PWD:/work" -w /work node:24 bash -lc "npm run typecheck && npm test"
- Local targeted counts: node --import tsx --test tests/agents-count.test.ts tests/workspace-dialog.test.ts tests/folder-rules.test.ts tests/chat-folder.test.ts tests/workspace-config.test.ts tests/openai-http.test.ts

## Known / needs user
- No Meta/OpenAI key on dev-upgrade stack, so a live Ember completion is still untested (PLAN 14.5).
- Disk /var/home ~98% used (~11G free) - avoid large builds.
- .tmp-android-wt/ untracked here - never commit.
